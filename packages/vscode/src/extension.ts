// What VS Code loads to start Tulis.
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
  type TextDocument,
} from "vscode";
import { createCacheCommands, type CacheCommands } from "./cache-commands.js";
import { createBranchChooser } from "./choose-branch.js";
import { createTermChooser, type TermChooser } from "./choose-term.js";
import { createDismissals } from "./dismiss-flag.js";
import {
  createEngineHost,
  type EngineHost,
  type EngineWorker,
} from "./engine-host.js";
import { createEvidenceSource } from "./evidence-source.js";
import { createFlagPanel, type FlagPanel } from "./flag-panel.js";
import { folderNameAt } from "./failure-notice.js";
import { createFolderNotices, OPEN_REPORT_COMMAND } from "./folder-notices.js";
import { findGitPath } from "./git-path.js";
import { createHighlights } from "./highlights.js";
import { createFlagHover, SHOW_EVIDENCE_COMMAND } from "./hover.js";
import { RESTART_LINE, STOPPED_LINE } from "./log-text.js";
import { goToFlag } from "./next-flag.js";
import { createExampleOpener, MAIN_BRANCH_SCHEME } from "./open-example.js";
import { createLearnedNotice, type NoticeMemory } from "./learned-notice.js";
import { indexOpenFolders } from "./open-folders.js";
import { createPairQuestions } from "./pair-questions.js";
import { offer, tell } from "./notices.js";
import { createProblems } from "./problems.js";
import {
  createReportPages,
  REPORT_VIEW,
  type ReportPages,
} from "./report-page.js";
import {
  createQuickFixes,
  providedCodeActionKinds,
  RECHECK_AFTER_FIX_COMMAND,
} from "./quick-fix.js";
import { createFixReview } from "./review-fixes.js";
import {
  checksWholePage,
  onSettingsChange,
  showsInProblems,
} from "./settings.js";
import { saveFailedLine } from "./team-text.js";
import { startWhenTrusted } from "./trust-gate.js";
import {
  NO_PAGE_MESSAGE,
  PAUSED_MESSAGE,
  RUN_VALIDATE_MESSAGE,
  OPEN_REPORT,
  SHOW_LOG,
  STOPPED_MESSAGE,
} from "./validate-text.js";
import { createValidator, type Checked, type Validator } from "./validate.js";
import type { CountEvent } from "./worker/count-messages.js";
import {
  isErrorName,
  type FolderProblem,
  type WorkerSetup,
} from "./worker/messages.js";
import { isCheck } from "./worker/team-messages.js";

/** The parts of VS Code's context that starting up needs. */
export type StartContext = Pick<
  ExtensionContext,
  "subscriptions" | "extensionUri"
> & {
  readonly extension: Pick<Extension<unknown>, "packageJSON">;
  readonly workspaceState: NoticeMemory;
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
  /**
   * Takes whatever the command was run with: the address of an open page, and
   * from the lightbulb the page's version and the fix's check.
   */
  readonly recheckAfterFix: (
    address: unknown,
    offered: unknown,
    check: unknown,
  ) => Checked;
  readonly reviewAllFixes: () => Promise<void>;
  readonly goToFlag: (direction: "next" | "previous") => Promise<void>;
  readonly cache: CacheCommands;
  readonly terms: TermChooser;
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
  const choice = await window.showErrorMessage(STOPPED_MESSAGE, SHOW_LOG);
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
    log.warn(saveFailedLine(folderNameAt(folder), what, errorName));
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
  reports: ReportPages,
  memory: NoticeMemory,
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
  const notice = createLearnedNotice(memory, (message) => {
    offer(message, OPEN_REPORT, () =>
      commands.executeCommand(OPEN_REPORT_COMMAND),
    );
  });
  const folderNotices = createFolderNotices();
  // Folders are asked for first, so a check never gets ahead of the learning.
  const folders = indexOpenFolders(
    async (folder, onProgress) => {
      const outcome = await (await ready)?.indexFolder(folder, onProgress);
      // A list asked for before the learning may be the old one.
      if (outcome !== undefined && outcome.kind !== "stopped") {
        pairs.learned(folder);
      }
      return outcome;
    },
    log,
    (folder, outcome, quiet) => {
      if (!quiet) notice(folder.toString(), outcome);
      folderNotices(folder.toString(), outcome);
      reports.learned(folder.fsPath);
    },
  );
  const highlights = createHighlights();
  const chooseBranch = createBranchChooser({
    list: async (folder) => (await ready)?.findBranches(folder),
    save: (wanted) =>
      loggedSave(log, wanted.folder, "the main branch", async () =>
        (await ready)?.chooseBranch(wanted),
      ),
    relearn: (folder) => {
      void folders.relearn(folder);
    },
    validate: (page) => {
      void validator.validatePage(page);
    },
  });
  const validator: Validator = createValidator({
    chooseBranch,
    wholePage: (page) => checksWholePage(page.uri),
    check: async (page) => (await ready)?.checkPage(page),
    learning: (folder) => folders.learning(folder),
    // The cache commands are made below, and only asked once a check waits.
    held: () => folders.learningAny() || cache.clearing(),
    progress: (folder) => folders.progress(folder),
    onProgress: (listener) => folders.onDidChange(listener),
    highlights,
    log,
    isStopped: () => stopped,
    showStopped: () => {
      showStopped(log);
    },
  });
  const problems = createProblems(highlights, showsInProblems);
  const cache = createCacheCommands({
    clear: async (folder) => (await ready)?.clearCache(folder),
    relearn: (folder) => folders.relearn(folder, true),
    recheck: (folder) => {
      validator.recheckFolder(folder);
    },
    forgetPairs: (folder) => {
      pairs.learned(folder);
    },
    chooseBranch,
    log,
  });
  const dismissals = createDismissals({
    save: (wanted) =>
      loggedSave(log, wanted.folder, "a dismissal", async () =>
        (await ready)?.dismiss(wanted),
      ),
    hideKind: validator.hideKind,
    tell,
  });
  const terms = createTermChooser({
    list: async (folder, group) => (await ready)?.listTerms(folder, group),
    save: (wanted) =>
      loggedSave(log, wanted.folder, "a term", async () =>
        (await ready)?.chooseTerm(wanted),
      ),
    // The same as after a new word pair.
    relearn: (folder) => {
      void folders.relearn(folder);
      validator.recheckFolder(folder);
    },
    chooseBranch,
    log,
  });
  const evidence = createEvidenceSource(async (query) =>
    (await ready)?.findEvidence(query),
  );
  const examples = createExampleOpener({
    read: async (request) => (await ready)?.readExample(request),
  });
  reports.start({
    load: async (folder) => (await ready)?.buildReport(folder),
    openExample: (folder, example) => examples.open(folder, example),
    chooseBranch,
    showStopped: () => {
      showStopped(log);
    },
    log,
  });
  const countFixes = (page: TextDocument, event: CountEvent): void => {
    const folder = workspace.getWorkspaceFolder(page.uri)?.uri.fsPath;
    if (folder === undefined) return;
    // Not waited for, and a count that is lost changes nothing.
    ready
      .then((started) => started?.countFixes({ folder, event }))
      .catch(() => undefined);
  };
  const fixReview = createFixReview({
    flags: (page) => highlights.flags(page),
    count: countFixes,
    tell,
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
    fixReview,
    ...providers,
    problems,
    onSettingsChange({
      wholePage: validator.recheckChangedScope,
      problems: problems.refresh,
    }),
  );
  panel.start({
    flags: (page) => highlights.flags(page),
    status: validator.status,
    notes: validator.notes,
    onDidChange: validator.onDidChange,
    evidence,
    openExample: (folder, example) => examples.open(folder, example),
    dismiss: (page, flag) => dismissals.dismiss(page, flag),
    chooseTerm: terms.fromFlag,
    fixes: {
      fixCount: fixReview.fixCount,
      review: fixReview.review,
      applied: (page, check) => {
        const checks = check === undefined ? [] : [check];
        countFixes(page, { kind: "saved", checks });
      },
    },
    pairs,
  });
  return {
    cache,
    terms,
    validate: validator.validate,
    recheckAfterFix(address, offered, check) {
      const page =
        typeof address === "string"
          ? workspace.textDocuments.find(
              (document) => document.uri.toString() === address,
            )
          : undefined;
      if (page === undefined) return Promise.resolve(undefined);
      // Only the lightbulb gives a version. The same one means the writer
      // looked at the fix and turned it down.
      const wentIn =
        typeof offered === "number" &&
        Number.isSafeInteger(offered) &&
        offered >= 0 &&
        offered !== page.version &&
        (check === undefined || isCheck(check));
      const rechecked = validator.recheckAfterFix(page);
      if (wentIn) {
        const checks = check === undefined ? [] : [check];
        // Counted after the check, which would have to wait for it.
        const count = (): void => {
          countFixes(page, { kind: "saved", checks });
        };
        rechecked.then(count, count);
      }
      return rechecked;
    },
    reviewAllFixes() {
      const page = window.activeTextEditor?.document;
      const language = page?.languageId;
      if (
        page === undefined ||
        (language !== "markdown" && language !== "mdx")
      ) {
        tell(NO_PAGE_MESSAGE);
      } else if (highlights.flags(page) === undefined) {
        tell(RUN_VALIDATE_MESSAGE);
      } else {
        // The preview may never be answered, so the command does not wait.
        fixReview.review(page).catch(() => undefined);
      }
      return Promise.resolve();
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
  const reports = createReportPages(context.extensionUri);

  context.subscriptions.push(
    log,
    panel,
    window.registerWebviewViewProvider("tulis.flags", panel.provider),
    reports,
    window.registerWebviewPanelSerializer(REPORT_VIEW, reports),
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
    commands.registerCommand("tulis.reviewAllFixes", () =>
      withEngine((started) => started.reviewAllFixes()),
    ),
    commands.registerCommand("tulis.chooseTerm", () =>
      withEngine((started) => started.terms.fromCommand()),
    ),
    commands.registerCommand("tulis.rebuildIndex", () =>
      withEngine((started) => started.cache.rebuild()),
    ),
    commands.registerCommand("tulis.clearCache", () =>
      withEngine((started) => started.cache.clear()),
    ),
    commands.registerCommand(OPEN_REPORT_COMMAND, () =>
      withEngine(() => reports.open()),
    ),
    // Run by the link in a hover, never by hand. VS Code hands the link's list
    // over as separate arguments.
    commands.registerCommand(SHOW_EVIDENCE_COMMAND, (...args: unknown[]) =>
      panel.showEvidence(args),
    ),
    // Run by a quick fix, never by the writer, so there is nothing to say.
    commands.registerCommand(
      RECHECK_AFTER_FIX_COMMAND,
      (address: unknown, offered: unknown, check: unknown) =>
        engine?.recheckAfterFix(address, offered, check) ??
        Promise.resolve(undefined),
    ),
  );
  log.info(`Tulis ${versionOf(context.extension.packageJSON)} started`);
  startWhenTrusted(context.subscriptions, log, () => {
    engine = startEngine(
      context.subscriptions,
      log,
      startWorker,
      panel,
      reports,
      context.workspaceState,
    );
  });
}
