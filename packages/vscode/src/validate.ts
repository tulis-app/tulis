// What happens when the writer clicks Validate: which page, what is sent to be
// checked, and what is shown when the answer comes.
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
  notCheckedMessage,
  resultStatus,
} from "./validate-text.js";
import type { CheckOutcome, PageFlag } from "./worker/messages.js";

export interface ValidatorOptions {
  /** Undefined when Tulis was closed before the page could be sent. */
  readonly check: (page: PageToCheck) => Promise<HostCheckOutcome | undefined>;
  /** Defined while the folder is still being learned. */
  readonly learning: (folder: string) => Promise<void> | undefined;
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
  readonly dispose: () => void;
}

/** A check that has not been answered yet. */
interface Check {
  /** The page's version when its text was sent. */
  readonly version: number;
  readonly folder: string;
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
  // Both by page address.
  const checks = new Map<string, Check>();
  const results = new Map<string, Result>();

  function statusFor(page: TextDocument): string | undefined {
    const address = page.uri.toString();
    const check = checks.get(address);
    if (check !== undefined) {
      return options.learning(check.folder) === undefined
        ? CHECKING_STATUS
        : LEARNING_STATUS;
    }
    const flags = highlights.flags(page);
    const result = results.get(address);
    if (flags === undefined || result === undefined) return undefined;
    return resultStatus(flags, result.lines, result.hadFlags);
  }

  const status = createPageStatus(statusFor);

  /** Forgets everything about a page that can't be checked. */
  function drop(page: TextDocument): void {
    const address = page.uri.toString();
    checks.delete(address);
    results.delete(address);
    highlights.clear(page);
    status.refresh();
  }

  function report(
    folder: string,
    outcome: Exclude<HostCheckOutcome, { kind: "checked" | "stopped" }>,
  ): void {
    if (outcome.kind === "not-checked") {
      tell(notCheckedMessage(outcome.reason));
      return;
    }
    log.warn(checkFailedLine(folder, outcome.errorName));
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
      results.set(address, {
        lines: outcome.lines,
        hadFlags: outcome.flags.length > 0,
      });
      highlights.set(page, flags);
      status.refresh();
      return flags;
    }
    drop(page);
    // Stopping has its own message, shown when it happened.
    if (outcome !== undefined && outcome.kind !== "stopped") {
      report(folderName, outcome);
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

  function start(page: TextDocument, folder: WorkspaceFolder): Checked {
    const address = page.uri.toString();
    const running = checks.get(address);
    if (running?.version === page.version) return running.done;
    const path = folder.uri.fsPath;
    const request = {
      folder: path,
      file: page.uri.fsPath,
      text: page.getText(),
    };
    const check: Check = {
      version: page.version,
      folder: path,
      eol: page.eol,
      edits: [],
      done: ask(request).then((outcome) =>
        finish(page, check, folder.name, outcome),
      ),
    };
    checks.set(address, check);
    status.refresh();
    // "Learning" turns into "checking" when the folder has been learned.
    void options.learning(path)?.then(status.refresh);
    return check.done;
  }

  const subscriptions = [
    workspace.onDidChangeTextDocument(({ document, contentChanges }) => {
      const check = checks.get(document.uri.toString());
      if (check === undefined) return;
      // New line endings replace the whole text, but move no words.
      const endingsChanged = document.eol !== check.eol;
      check.eol = document.eol;
      check.edits.push(textChanges(contentChanges, endingsChanged));
    }),
    workspace.onDidCloseTextDocument((page) => {
      checks.delete(page.uri.toString());
      results.delete(page.uri.toString());
      status.refresh();
    }),
    highlights.onDidChange(status.refresh),
    status,
  ];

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
      return start(page, folder);
    },
    dispose() {
      for (const subscription of subscriptions) subscription.dispose();
      checks.clear();
      results.clear();
    },
  };
}
