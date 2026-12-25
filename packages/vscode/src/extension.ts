// What VS Code loads to start Tulis.
import { basename } from "node:path";
import { Worker } from "node:worker_threads";
import {
  commands,
  languages,
  window,
  workspace,
  type Disposable,
  type DocumentSelector,
  type Extension,
  type ExtensionContext,
  type LogOutputChannel,
} from "vscode";
import { createDismissals } from "./dismiss-flag.js";
import {
  createEngineHost,
  type EngineHost,
  type EngineWorker,
} from "./engine-host.js";
import { createEvidenceSource } from "./evidence-source.js";
import { createFlagPanel, type FlagPanel } from "./flag-panel.js";
import { findGitPath } from "./git-path.js";
import { createHighlights } from "./highlights.js";
import { createFlagHover, SHOW_EVIDENCE_COMMAND } from "./hover.js";
import { RESTART_LINE, STOPPED_LINE } from "./log-text.js";
import { goToFlag } from "./next-flag.js";
import { createExampleOpener, MAIN_BRANCH_SCHEME } from "./open-example.js";
import { indexOpenFolders } from "./open-folders.js";
import { createPairQuestions } from "./pair-questions.js";
import {
  createQuickFixes,
  providedCodeActionKinds,
  RECHECK_AFTER_FIX_COMMAND,
} from "./quick-fix.js";
import { saveFailedLine } from "./team-text.js";
import { startWhenTrusted } from "./trust-gate.js";
import { PAUSED_MESSAGE, SHOW_LOG } from "./validate-text.js";
import {
  createValidator,
  tell,
  type Checked,
  type Validator,
} from "./validate.js";
import {
  isErrorName,
  type FolderProblem,
  type WorkerSetup,
} from "./worker/messages.js";

/** The parts of VS Code's context that starting up needs. */
export type StartContext = Pick<
  ExtensionContext,
  "subscriptions" | "extensionUri"
> & {
  readonly extension: Pick<Extension<unknown>, "packageJSON">;
};

export type StartWorker = (setup: WorkerSetup) => EngineWorker;

// The path is from the packed starter, which sits next to the engine folder.
const startPackedWorker: StartWorker = (setup) =>
  new Worker(new URL("./engine/editor-worker.js", import.meta.url), {
    workerData: setup,
  });

// Flags are only ever found on pages that are files.
const PAGES: DocumentSelector = [
  { language: "markdown", scheme: "file" },
  { language: "mdx", scheme: "file" },
];

/** What the commands run once the folder is trusted. */
interface Engine {
  readonly validate: Validator["validate"];
  /** Takes whatever the command was run with: the address of an open page. */
  readonly recheckAfterFix: (argument: unknown) => Checked;
  readonly goToFlag: (direction: "next" | "previous") => Promise<void>;
}

// A version number is short and holds no spaces or line breaks.
const VERSION = /^[0-9A-Za-z.+-]{1,64}$/;

function versionOf(manifest: unknown): string {
  if (
    typeof manifest === "object" &&
    manifest !== null &&
    "version" in manifest &&
    typeof manifest.version === "string" &&
    VERSION.test(manifest.version)
  ) {
    return manifest.version;
  }
  return "(unknown version)";
}

async function offerStoppedLog(log: LogOutputChannel): Promise<void> {
  const choice = await window.showErrorMessage(
    "Tulis stopped working. Reload the window to start it again.",
    SHOW_LOG,
  );
  if (choice === SHOW_LOG) log.show();
}

/** Says that Tulis is off, without waiting for the writer. */
function showStopped(log: LogOutputChannel): void {
  // The log may already be closed by the time the button is pressed.
  offerStoppedLog(log).catch(() => undefined);
}

/**
 * Makes the save, and logs a failure the writer is told to look up in the log.
 * A rejection is passed on.
 */
async function loggedSave<
  Outcome extends
    | { readonly kind: string }
    | {
        readonly kind: "failed";
        readonly problem: FolderProblem;
        readonly errorName: string | undefined;
      }
    | undefined,
>(
  log: Pick<LogOutputChannel, "warn">,
  folder: string,
  what: Parameters<typeof saveFailedLine>[1],
  save: () => Promise<Outcome>,
): Promise<Outcome> {
  const warn = (errorName: string | undefined): void => {
    const open = workspace.workspaceFolders?.find(
      ({ uri }) => uri.fsPath === folder,
    );
    log.warn(saveFailedLine(open?.name ?? basename(folder), what, errorName));
  };
  let outcome: Outcome;
  try {
    outcome = await save();
  } catch (error) {
    // The name only: a message or a path could hold words from the repo.
    const name = error instanceof Error ? error.name : undefined;
    warn(isErrorName(name) ? name : undefined);
    throw error;
  }
  if (
    outcome !== undefined &&
    "problem" in outcome &&
    outcome.problem === "other"
  ) {
    warn(outcome.errorName);
  }
  return outcome;
}

/** Starts all that needs trust, and returns what the commands run. */
function startEngine(
  subscriptions: ExtensionContext["subscriptions"],
  log: LogOutputChannel,
  startWorker: StartWorker,
  panel: FlagPanel,
): Engine {
  const closing = new AbortController();
  let host: EngineHost | undefined;
  let stopped = false;
  const ready = findGitPath(closing.signal).then((gitPath) => {
    // Tulis may have been closed while the git extension was being asked.
    if (closing.signal.aborted) return undefined;
    host = createEngineHost({
      startWorker: () => startWorker({ gitPath }),
      onRestart: () => {
        log.warn(RESTART_LINE);
      },
      onStopped: () => {
        stopped = true;
        log.error(STOPPED_LINE);
        showStopped(log);
      },
    });
    return host;
  });
  subscriptions.push({
    dispose: () => {
      closing.abort();
      host?.close().catch(() => undefined);
    },
  });
  const pairs = createPairQuestions({
    find: async (wanted) => (await ready)?.findPairs(wanted),
    save: (wanted) =>
      loggedSave(log, wanted.folder, "a word pair answer", async () =>
        (await ready)?.answerPair(wanted),
      ),
    send: panel.showPairs,
    // The new pair takes effect once the folder is learned and checked again.
    relearn: (folder) => {
      void folders.relearn(folder);
      validator.recheckFolder(folder);
    },
    tell,
  });
  // Folders are asked for first, so a check never gets ahead of the learning.
  const folders = indexOpenFolders(async (folder) => {
    const outcome = await (await ready)?.indexFolder(folder);
    // A list asked for before the learning may be the old one.
    if (outcome !== undefined && outcome.kind !== "stopped") {
      pairs.learned(folder);
    }
    return outcome;
  }, log);
  const highlights = createHighlights();
  const validator = createValidator({
    check: async (page) => (await ready)?.checkPage(page),
    learning: (folder) => folders.learning(folder),
    highlights,
    log,
    isStopped: () => stopped,
    showStopped: () => {
      showStopped(log);
    },
  });
  const dismissals = createDismissals({
    save: (wanted) =>
      loggedSave(log, wanted.folder, "a dismissal", async () =>
        (await ready)?.dismiss(wanted),
      ),
    hideKind: validator.hideKind,
    tell,
  });
  const evidence = createEvidenceSource(async (query) =>
    (await ready)?.findEvidence(query),
  );
  const examples = createExampleOpener({
    read: async (request) => (await ready)?.readExample(request),
  });
  const providers: Disposable[] = [
    workspace.registerTextDocumentContentProvider(
      MAIN_BRANCH_SCHEME,
      examples.provider,
    ),
    languages.registerHoverProvider(PAGES, createFlagHover(highlights)),
    languages.registerCodeActionsProvider(PAGES, createQuickFixes(highlights), {
      providedCodeActionKinds,
    }),
  ];
  subscriptions.push(
    folders,
    highlights,
    validator,
    validator.onDidValidate((page) => {
      pairs.validated(page);
    }),
    pairs,
    examples,
    ...providers,
  );
  panel.start({
    flags: (page) => highlights.flags(page),
    status: validator.status,
    onDidChange: validator.onDidChange,
    evidence,
    openExample: (folder, example) => examples.open(folder, example),
    dismiss: (page, flag) => dismissals.dismiss(page, flag),
    pairs,
  });
  return {
    validate: validator.validate,
    recheckAfterFix(argument) {
      const page =
        typeof argument === "string"
          ? workspace.textDocuments.find(
              (document) => document.uri.toString() === argument,
            )
          : undefined;
      return page === undefined
        ? Promise.resolve(undefined)
        : validator.recheckAfterFix(page);
    },
    goToFlag: (direction) => goToFlag(highlights, direction),
  };
}

/** Returns at once; indexing carries on afterwards. */
export function activate(
  context: StartContext,
  startWorker: StartWorker = startPackedWorker,
): void {
  const log = window.createOutputChannel("Tulis", { log: true });
  // Undefined until the folder is trusted.
  let engine: Engine | undefined;

  /** Runs what needs the engine, or says that Tulis is paused. */
  function withEngine<T>(
    run: (started: Engine) => Promise<T>,
  ): Promise<T | undefined> {
    if (engine !== undefined) return run(engine);
    tell(PAUSED_MESSAGE);
    return Promise.resolve(undefined);
  }

  // Made before trust, so that it can say Tulis is paused.
  const panel = createFlagPanel(context.extensionUri);

  context.subscriptions.push(
    log,
    panel,
    window.registerWebviewViewProvider("tulis.flags", panel.provider),
    commands.registerCommand("tulis.showLog", () => {
      log.show();
    }),
    commands.registerCommand("tulis.validate", (argument: unknown) =>
      withEngine((started) => started.validate(argument)),
    ),
    commands.registerCommand("tulis.nextDrift", () =>
      withEngine((started) => started.goToFlag("next")),
    ),
    commands.registerCommand("tulis.previousDrift", () =>
      withEngine((started) => started.goToFlag("previous")),
    ),
    commands.registerCommand("tulis.showFlags", () => panel.show()),
    // Run by the link in a hover, never by hand. VS Code hands the link's list
    // over as separate arguments.
    commands.registerCommand(SHOW_EVIDENCE_COMMAND, (...args: unknown[]) =>
      panel.showEvidence(args),
    ),
    // Run by a quick fix, never by the writer, so there is nothing to say.
    commands.registerCommand(
      RECHECK_AFTER_FIX_COMMAND,
      (argument: unknown) =>
        engine?.recheckAfterFix(argument) ?? Promise.resolve(undefined),
    ),
  );
  log.info(`Tulis ${versionOf(context.extension.packageJSON)} started`);
  startWhenTrusted(context.subscriptions, log, () => {
    engine = startEngine(context.subscriptions, log, startWorker, panel);
  });
}
