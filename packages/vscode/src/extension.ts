// What VS Code loads to start Tulis.
import { Worker } from "node:worker_threads";
import {
  commands,
  window,
  type Extension,
  type ExtensionContext,
  type LogOutputChannel,
} from "vscode";
import {
  createEngineHost,
  type EngineHost,
  type EngineWorker,
} from "./engine-host.js";
import { findGitPath } from "./git-path.js";
import { createHighlights } from "./highlights.js";
import { RESTART_LINE, STOPPED_LINE } from "./log-text.js";
import { indexOpenFolders } from "./open-folders.js";
import { startWhenTrusted } from "./trust-gate.js";
import { PAUSED_MESSAGE, SHOW_LOG } from "./validate-text.js";
import { createValidator, tell, type Validator } from "./validate.js";
import type { WorkerSetup } from "./worker/messages.js";

/** The parts of VS Code's context that starting up needs. */
export type StartContext = Pick<ExtensionContext, "subscriptions"> & {
  readonly extension: Pick<Extension<unknown>, "packageJSON">;
};

export type StartWorker = (setup: WorkerSetup) => EngineWorker;

// The path is from the packed starter, which sits next to the engine folder.
const startPackedWorker: StartWorker = (setup) =>
  new Worker(new URL("./engine/editor-worker.js", import.meta.url), {
    workerData: setup,
  });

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

/** Starts all that needs trust, and returns what Validate runs. */
function startEngine(
  subscriptions: ExtensionContext["subscriptions"],
  log: LogOutputChannel,
  startWorker: StartWorker,
): Validator["validate"] {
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
  // Folders are asked for first, so a check never gets ahead of the learning.
  const folders = indexOpenFolders(
    async (folder) => (await ready)?.indexFolder(folder),
    log,
  );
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
  subscriptions.push(folders, highlights, validator);
  return validator.validate;
}

/** Returns at once; indexing carries on afterwards. */
export function activate(
  context: StartContext,
  startWorker: StartWorker = startPackedWorker,
): void {
  const log = window.createOutputChannel("Tulis", { log: true });
  // Undefined until the folder is trusted.
  let validate: Validator["validate"] | undefined;
  context.subscriptions.push(
    log,
    commands.registerCommand("tulis.showLog", () => {
      log.show();
    }),
    commands.registerCommand("tulis.validate", (argument: unknown) => {
      if (validate !== undefined) return validate(argument);
      tell(PAUSED_MESSAGE);
      return Promise.resolve(undefined);
    }),
  );
  log.info(`Tulis ${versionOf(context.extension.packageJSON)} started`);
  startWhenTrusted(context.subscriptions, log, () => {
    validate = startEngine(context.subscriptions, log, startWorker);
  });
}
