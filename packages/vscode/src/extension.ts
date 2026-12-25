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
import { RESTART_LINE, STOPPED_LINE } from "./log-text.js";
import { indexOpenFolders } from "./open-folders.js";
import { startWhenTrusted } from "./trust-gate.js";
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

async function reportStopped(log: LogOutputChannel): Promise<void> {
  log.error(STOPPED_LINE);
  const choice = await window.showErrorMessage(
    "Tulis stopped working. Reload the window to start it again.",
    "Show Log",
  );
  if (choice === "Show Log") log.show();
}

function startEngine(
  subscriptions: ExtensionContext["subscriptions"],
  log: LogOutputChannel,
  startWorker: StartWorker,
): void {
  const closing = new AbortController();
  let host: EngineHost | undefined;
  const ready = findGitPath(closing.signal).then((gitPath) => {
    // Tulis may have been closed while the git extension was being asked.
    if (closing.signal.aborted) return undefined;
    host = createEngineHost({
      startWorker: () => startWorker({ gitPath }),
      onRestart: () => {
        log.warn(RESTART_LINE);
      },
      onStopped: () => {
        // The log may already be closed by the time the button is pressed.
        reportStopped(log).catch(() => undefined);
      },
    });
    return host;
  });
  subscriptions.push(
    {
      dispose: () => {
        closing.abort();
        host?.close().catch(() => undefined);
      },
    },
    indexOpenFolders(async (folder) => (await ready)?.indexFolder(folder), log),
  );
}

/** Returns at once; indexing carries on afterwards. */
export function activate(
  context: StartContext,
  startWorker: StartWorker = startPackedWorker,
): void {
  const log = window.createOutputChannel("Tulis", { log: true });
  context.subscriptions.push(
    log,
    commands.registerCommand("tulis.showLog", () => {
      log.show();
    }),
  );
  log.info(`Tulis ${versionOf(context.extension.packageJSON)} started`);
  startWhenTrusted(context.subscriptions, log, () => {
    startEngine(context.subscriptions, log, startWorker);
  });
}
