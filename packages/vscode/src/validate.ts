// What happens when the writer clicks Validate: which page, what is sent to be
// checked, and what is shown when the answer comes. Also the quiet re-check
// that follows a fix, and an undo or redo after one.
import {
  Uri,
  window,
  workspace,
  type LogOutputChannel,
  type TextDocument,
  type WorkspaceFolder,
} from "vscode";
import type { HostCheckOutcome, PageToCheck } from "./engine-host.js";
import type { Highlights } from "./highlights.js";
import { moveFlags, textChanges, type TextChange } from "./move-flags.js";
import { createPageStatus } from "./page-status.js";
import {
  CHECKING_STATUS,
  LEARNING_STATUS,
  NO_PAGE_MESSAGE,
  OPEN_FOLDER_MESSAGE,
  SAVE_FIRST_MESSAGE,
  SHOW_LOG,
  checkFailedLine,
  failedMessage,
  learningStatus,
  notCheckedMessage,
  resultStatus,
} from "./validate-text.js";
import type { CheckOutcome, PageFlag } from "./worker/messages.js";
import type { Progress } from "./worker/progress-throttle.js";

export interface ValidatorOptions {
  /** Undefined when Tulis was closed before the page could be sent. */
  readonly check: (page: PageToCheck) => Promise<HostCheckOutcome | undefined>;
  /** Defined while the folder is still being learned. */
  readonly learning: (folder: string) => Promise<void> | undefined;
  /** How far the folder's learning has got, once numbers have come. */
  readonly progress?: (folder: string) => Progress | undefined;
  /** Says when `progress` may have changed for a folder. */
  readonly onProgress?: (listener: (folder: string) => void) => {
    dispose(): void;
  };
  readonly highlights: Highlights;
  readonly log: Pick<LogOutputChannel, "warn" | "show">;
  /** True once the worker has crashed twice and stays off. */
  readonly isStopped: () => boolean;
  readonly showStopped: () => void;
}

/** The flags now shown, or undefined when nothing was checked. */
export type Checked = Promise<readonly PageFlag[] | undefined>;

export interface Validator {
  /** `argument` is whatever the command was run with. */
  readonly validate: (argument: unknown) => Checked;
  /**
   * Checks a page that has a result again, after a fix was applied to it.
   * Shows no messages, and changes nothing if the page can't be checked. A
   * failure is only written to the log.
   */
  readonly recheckAfterFix: (page: TextDocument) => Checked;
  /**
   * Shows no flags of this check on this page from now until it is closed.
   * Returns how many flags were taken out now.
   */
  readonly hideKind: (page: TextDocument, check: string) => number;
  /** Checks again, quietly, each page of this folder that has a result. */
  readonly recheckFolder: (folder: string) => void;
  /**
   * Called when the writer's own Validate got a result, before what there is to
   * say about the page changes.
   */
  readonly onDidValidate: (listener: (page: TextDocument) => void) => {
    dispose(): void;
  };
  /** The status text for a page, or undefined when there is nothing to say. */
  readonly status: (page: TextDocument) => string | undefined;
  /** Called each time what there is to say about a page may have changed. */
  readonly onDidChange: (listener: () => void) => { dispose(): void };
  readonly dispose: () => void;
}

/** A check that has not been answered yet. */
interface Check {
  /** The page's version when its text was sent. */
  readonly version: number;
  readonly folder: string;
  /** True for the writer's own Validate, false for a re-check. */
  readonly counted: boolean;
  /** The page's line endings as of the last event. */
  eol: TextDocument["eol"];
  /** The edits made since, one entry for each event. */
  readonly edits: (readonly TextChange[])[];
  readonly done: Checked;
}

/** What the last check of a page found, besides its flags. */
interface Result {
  readonly lines: Extract<CheckOutcome, { kind: "checked" }>["lines"];
  readonly hadFlags: boolean;
}

/** How long the writer must pause after an undo or redo before a re-check. */
const UNDO_PAUSE_MS = 300;

/** Shows a message without waiting for the writer to close it. */
export function tell(message: string): void {
  Promise.resolve(window.showInformationMessage(message)).catch(
    () => undefined,
  );
}

async function offerLog(
  message: string,
  log: Pick<LogOutputChannel, "show">,
): Promise<void> {
  const choice = await window.showInformationMessage(message, SHOW_LOG);
  if (choice === SHOW_LOG) log.show();
}

/**
 * The page whose title button was clicked, else the active one. The argument
 * only picks among the pages on screen.
 */
function pageFor(argument: unknown): TextDocument | undefined {
  if (argument instanceof Uri) {
    const address = argument.toString();
    const clicked = window.visibleTextEditors.find(
      ({ document }) => document.uri.toString() === address,
    );
    if (clicked !== undefined) return clicked.document;
  }
  return window.activeTextEditor?.document;
}

/** The open folder that holds the page, or why the page can't be checked. */
function folderOf(page: TextDocument): WorkspaceFolder | string {
  if (page.languageId !== "markdown" && page.languageId !== "mdx") {
    return notCheckedMessage({ kind: "not-markdown" });
  }
  if (page.uri.scheme === "untitled") return SAVE_FIRST_MESSAGE;
  const folder = workspace.getWorkspaceFolder(page.uri);
  if (folder === undefined || page.uri.scheme !== "file") {
    return OPEN_FOLDER_MESSAGE;
  }
  return folder;
}

export function createValidator(options: ValidatorOptions): Validator {
  const { highlights, log } = options;
  // All by page address.
  const checks = new Map<string, Check>();
  const results = new Map<string, Result>();
  /** Re-checks that wait for a running check. */
  const queued = new Map<string, Checked>();
  /** Pages a fix was applied to, where undo and redo start a re-check. */
  const fixed = new Set<string>();
  /** The checks hidden on a page, kept until it is closed. */
  const hidden = new Map<string, Set<string>>();
  /** Re-checks that wait for the writer to pause. */
  const timers = new Map<string, ReturnType<typeof setTimeout>>();

  /**
   * How far the learning of the page's folder has got. Undefined for a page
   * that is not one Tulis checks.
   */
  function progressFor(page: TextDocument): Progress | undefined {
    // Nothing to look up while no folder has numbers, which is nearly always.
    if (counting.size === 0) return undefined;
    const folder = folderOf(page);
    return typeof folder === "string"
      ? undefined
      : options.progress?.(folder.uri.fsPath);
  }

  /** `numbers` is false for what must not change with each step. */
  function statusFor(page: TextDocument, numbers: boolean): string | undefined {
    const address = page.uri.toString();
    const check = checks.get(address);
    // A re-check is quiet: the count stays while it runs.
    if (check?.counted === true) {
      if (options.learning(check.folder) === undefined) return CHECKING_STATUS;
      return numbers
        ? learningStatus(options.progress?.(check.folder))
        : LEARNING_STATUS;
    }
    const flags = highlights.flags(page);
    const result = results.get(address);
    if (flags === undefined || result === undefined) {
      // Only once numbers have come, so a saved index shows nothing.
      const progress = progressFor(page);
      if (progress === undefined) return undefined;
      return numbers ? learningStatus(progress) : LEARNING_STATUS;
    }
    return resultStatus(flags, result.lines, result.hadFlags);
  }

  /** The folders that have numbers now. */
  const counting = new Set<string>();
  const status = createPageStatus(
    (page) => statusFor(page, true),
    (page) => statusFor(page, false),
  );
  const listeners = new Set<() => void>();
  const validated = new Set<(page: TextDocument) => void>();

  function refresh(): void {
    status.refresh();
    for (const listener of [...listeners]) listener();
  }

  function progressed(folder: string): void {
    const has = options.progress?.(folder) !== undefined;
    // Only the status bar shows each step. The others hear when numbers start
    // or end.
    if (has === counting.has(folder)) {
      status.refresh();
      return;
    }
    if (has) counting.add(folder);
    else counting.delete(folder);
    refresh();
  }

  /** The same list when nothing is hidden, and the same flags always. */
  function shown(
    address: string,
    flags: readonly PageFlag[],
  ): readonly PageFlag[] {
    const kinds = hidden.get(address);
    if (kinds === undefined) return flags;
    const kept = flags.filter(
      ({ dismiss }) => dismiss === undefined || !kinds.has(dismiss),
    );
    return kept.length === flags.length ? flags : kept;
  }

  function forget(address: string): void {
    checks.delete(address);
    results.delete(address);
    queued.delete(address);
    fixed.delete(address);
    clearTimeout(timers.get(address));
    timers.delete(address);
  }

  /** Forgets everything about a page that can't be checked. */
  function drop(page: TextDocument): void {
    forget(page.uri.toString());
    highlights.clear(page);
    refresh();
  }

  function report(
    outcome: Exclude<HostCheckOutcome, { kind: "checked" | "stopped" }>,
  ): void {
    if (outcome.kind === "not-checked") {
      tell(notCheckedMessage(outcome.reason));
      return;
    }
    const message = failedMessage(outcome.problem);
    if (outcome.problem === "other") {
      offerLog(message, log).catch(() => undefined);
    } else {
      tell(message);
    }
  }

  function finish(
    page: TextDocument,
    check: Check,
    folderName: string,
    outcome: HostCheckOutcome | undefined,
  ): readonly PageFlag[] | undefined {
    const address = page.uri.toString();
    // The page was closed, a newer check took over, or Tulis was closed.
    if (checks.get(address) !== check) return undefined;
    checks.delete(address);
    if (outcome?.kind === "checked") {
      let flags = outcome.flags;
      for (const changes of check.edits) flags = moveFlags(flags, changes);
      flags = shown(address, flags);
      results.set(address, {
        lines: outcome.lines,
        hadFlags: outcome.flags.length > 0,
      });
      // A re-check is not the writer asking for another look.
      if (check.counted) {
        for (const listener of [...validated]) listener(page);
      }
      highlights.set(page, flags);
      refresh();
      return flags;
    }
    // A failed re-check is quiet for the writer, but the log still says so.
    if (outcome?.kind === "failed") {
      log.warn(checkFailedLine(folderName, outcome.errorName));
    }
    if (!check.counted) return undefined;
    drop(page);
    // Stopping has its own message, shown when it happened.
    if (outcome !== undefined && outcome.kind !== "stopped") {
      report(outcome);
    }
    return undefined;
  }

  async function ask(page: PageToCheck): Promise<HostCheckOutcome | undefined> {
    try {
      return await options.check(page);
    } catch {
      return { kind: "failed", problem: "other", errorName: undefined };
    }
  }

  function start(
    page: TextDocument,
    folder: WorkspaceFolder,
    counted: boolean,
  ): Checked {
    const address = page.uri.toString();
    const running = checks.get(address);
    // A re-check never answers a click: it is left out of the writer's stats.
    if (running?.counted === true && running.version === page.version) {
      return running.done;
    }
    const path = folder.uri.fsPath;
    const request = {
      folder: path,
      file: page.uri.fsPath,
      text: page.getText(),
      count: counted,
    };
    const check: Check = {
      version: page.version,
      folder: path,
      counted,
      eol: page.eol,
      edits: [],
      done: ask(request).then((outcome) =>
        finish(page, check, folder.name, outcome),
      ),
    };
    checks.set(address, check);
    refresh();
    // "Learning" turns into "checking" when the folder has been learned.
    void options.learning(path)?.then(refresh);
    return check.done;
  }

  function recheck(page: TextDocument): Checked {
    const address = page.uri.toString();
    const waiting = queued.get(address);
    if (waiting !== undefined) return waiting;
    if (!results.has(address) || options.isStopped()) {
      return Promise.resolve(undefined);
    }
    const running = checks.get(address);
    if (running !== undefined) {
      const next: Checked = running.done.then(() => {
        // The page was closed or dropped while this one waited.
        if (queued.get(address) !== next) return undefined;
        queued.delete(address);
        return recheck(page);
      });
      queued.set(address, next);
      return next;
    }
    const folder = folderOf(page);
    if (typeof folder === "string") return Promise.resolve(undefined);
    return start(page, folder, false);
  }

  /** Starts, or puts off, the re-check that follows an undo or redo. */
  function recheckAfterPause(page: TextDocument, undone: boolean): void {
    const address = page.uri.toString();
    const timer = timers.get(address);
    if (timer === undefined && !(undone && fixed.has(address))) return;
    clearTimeout(timer);
    timers.set(
      address,
      setTimeout(() => {
        timers.delete(address);
        void recheck(page);
      }, UNDO_PAUSE_MS),
    );
  }

  const subscriptions: { dispose(): void }[] = [
    workspace.onDidChangeTextDocument(
      ({ document, contentChanges, reason }) => {
        // Only an undo or a redo has a reason. Saving sends no changes.
        if (contentChanges.length > 0) {
          recheckAfterPause(document, reason !== undefined);
        }
        const check = checks.get(document.uri.toString());
        if (check === undefined) return;
        // New line endings replace the whole text, but move no words.
        const endingsChanged = document.eol !== check.eol;
        check.eol = document.eol;
        check.edits.push(textChanges(contentChanges, endingsChanged));
      },
    ),
    workspace.onDidCloseTextDocument((page) => {
      forget(page.uri.toString());
      hidden.delete(page.uri.toString());
      refresh();
    }),
    highlights.onDidChange(refresh),
    status,
  ];
  if (options.onProgress !== undefined) {
    subscriptions.push(options.onProgress(progressed));
  }

  return {
    validate(argument) {
      const page = pageFor(argument);
      if (page === undefined) {
        tell(NO_PAGE_MESSAGE);
        return Promise.resolve(undefined);
      }
      const folder = folderOf(page);
      if (typeof folder === "string") {
        drop(page);
        tell(folder);
        return Promise.resolve(undefined);
      }
      if (options.isStopped()) {
        drop(page);
        options.showStopped();
        return Promise.resolve(undefined);
      }
      return start(page, folder, true);
    },
    recheckAfterFix(page) {
      fixed.add(page.uri.toString());
      return recheck(page);
    },
    hideKind(page, check) {
      // Nothing more will say when a closed page is closed.
      if (page.isClosed) return 0;
      const address = page.uri.toString();
      const kinds = hidden.get(address) ?? new Set<string>();
      hidden.set(address, kinds.add(check));
      const flags = highlights.flags(page);
      if (flags === undefined) return 0;
      const kept = shown(address, flags);
      if (kept === flags) return 0;
      highlights.set(page, kept);
      refresh();
      return flags.length - kept.length;
    },
    recheckFolder(folder) {
      for (const page of workspace.textDocuments) {
        if (workspace.getWorkspaceFolder(page.uri)?.uri.fsPath === folder) {
          void recheck(page);
        }
      }
    },
    status: (page) => statusFor(page, false),
    onDidValidate(listener) {
      validated.add(listener);
      return {
        dispose: () => {
          validated.delete(listener);
        },
      };
    },
    onDidChange(listener) {
      listeners.add(listener);
      return {
        dispose: () => {
          listeners.delete(listener);
        },
      };
    },
    dispose() {
      for (const subscription of subscriptions) subscription.dispose();
      for (const timer of timers.values()) clearTimeout(timer);
      timers.clear();
      checks.clear();
      results.clear();
      queued.clear();
      fixed.clear();
      hidden.clear();
      listeners.clear();
      counting.clear();
      validated.clear();
    },
  };
}
