// The two commands about a folder's saved cache: Rebuild Index and Clear Cache.
import {
  window,
  workspace,
  type LogOutputChannel,
  type TextDocument,
} from "vscode";
import type { HostOutcome, Stopped } from "./engine-host.js";
import { FAILED, folderNameAt, tellFailure } from "./failure-notice.js";
import { offer, tell } from "./notices.js";
import {
  CACHE_CLEARED_MESSAGE,
  CLEAR_FAILED_MESSAGE,
  NO_CACHE_MESSAGE,
  OPEN_A_FOLDER_MESSAGE,
  SHOW_LOG,
  clearFailedLine,
  failedMessage,
  rebuiltMessage,
} from "./validate-text.js";
import type { ClearOutcome, Failed } from "./worker/messages.js";

export interface CacheCommandsOptions {
  /** Undefined when Tulis was closed before it could be asked for. */
  readonly clear: (
    folder: string,
  ) => Promise<ClearOutcome | Stopped | undefined>;
  /** Undefined for a folder that isn't open. */
  readonly relearn: (
    folder: string,
  ) => Promise<HostOutcome | undefined> | undefined;
  /** Checks again the pages of the folder that have a result. */
  readonly recheck: (folder: string) => void;
  /** The folder's saved suggestions are gone. */
  readonly forgetPairs: (folder: string) => void;
  readonly chooseBranch: (
    folder: string,
    page: TextDocument | undefined,
  ) => unknown;
  readonly log: Pick<LogOutputChannel, "warn" | "show">;
}

export interface CacheCommands {
  /** True while a clear has been asked for and not answered. */
  readonly clearing: () => boolean;
  /** True when the folder was learned again from nothing. Never rejects. */
  readonly rebuild: () => Promise<boolean>;
  /** True when no saved cache is left. Never rejects. */
  readonly clear: () => Promise<boolean>;
}

/**
 * The folder of the active page, else the only one that is open, else the one
 * the writer picks.
 */
export async function pickFolder(): Promise<string | undefined> {
  const page = window.activeTextEditor?.document;
  const holding = page && workspace.getWorkspaceFolder(page.uri);
  if (holding?.uri.scheme === "file") return holding.uri.fsPath;
  const [only, another] = (workspace.workspaceFolders ?? []).filter(
    ({ uri }) => uri.scheme === "file",
  );
  if (only === undefined) {
    tell(OPEN_A_FOLDER_MESSAGE);
    return undefined;
  }
  if (another === undefined) return only.uri.fsPath;
  const picked = await window.showWorkspaceFolderPick();
  return picked?.uri.scheme === "file" ? picked.uri.fsPath : undefined;
}

export function createCacheCommands(
  options: CacheCommandsOptions,
): CacheCommands {
  /** The rebuild under way in each folder. */
  const rebuilding = new Map<string, Promise<boolean>>();

  function logFailedClear(folder: string, failed: Failed): void {
    options.log.warn(clearFailedLine(folderNameAt(folder), failed.errorName));
  }

  let waiting = 0;

  /** Never rejects. */
  async function askToClear(folder: string) {
    waiting += 1;
    try {
      return await options.clear(folder);
    } catch {
      return FAILED;
    } finally {
      waiting -= 1;
    }
  }

  async function rebuildOnce(folder: string): Promise<boolean> {
    // The clear is asked for first, so that the learning comes after it.
    const clearing = askToClear(folder);
    const learning = options.relearn(folder);
    if (learning !== undefined) options.recheck(folder);
    const cleared = await clearing;
    const learned = await learning?.catch(() => FAILED);
    // Stopping has its own message, shown when it happened.
    if (cleared === undefined || cleared.kind === "stopped") return false;
    options.forgetPairs(folder);
    if (cleared.kind === "failed") logFailedClear(folder, cleared);
    const failed = cleared.kind === "failed" ? cleared : learned;
    if (failed === undefined || failed.kind === "stopped") return false;
    if (failed.kind === "indexed") {
      tell(rebuiltMessage(failed.conventions, failed.docs));
      return true;
    }
    const message = failedMessage(failed).replace(
      /^Not checked:/,
      "Not rebuilt:",
    );
    tellFailure(message, failed, {
      log: options.log,
      chooseBranch: () =>
        options.chooseBranch(folder, window.activeTextEditor?.document),
    });
    return false;
  }

  function rebuild(folder: string): Promise<boolean> {
    let running = rebuilding.get(folder);
    if (running === undefined) {
      running = rebuildOnce(folder).finally(() => {
        rebuilding.delete(folder);
      });
      rebuilding.set(folder, running);
    }
    return running;
  }

  async function clear(folder: string): Promise<boolean> {
    const outcome = await askToClear(folder);
    if (outcome === undefined || outcome.kind === "stopped") return false;
    options.forgetPairs(folder);
    if (outcome.kind === "failed") {
      logFailedClear(folder, outcome);
      offer(CLEAR_FAILED_MESSAGE, SHOW_LOG, () => {
        options.log.show();
      });
      return false;
    }
    tell(outcome.had ? CACHE_CLEARED_MESSAGE : NO_CACHE_MESSAGE);
    return true;
  }

  /** Runs `work` for the folder meant. Nothing is shown when that fails. */
  async function inFolder(
    work: (folder: string) => Promise<boolean>,
  ): Promise<boolean> {
    try {
      const folder = await pickFolder();
      return folder !== undefined && (await work(folder));
    } catch {
      // An error could hold words from the repo.
      return false;
    }
  }

  return {
    clearing: () => waiting > 0,
    rebuild: () => inFolder(rebuild),
    clear: () => inFolder(clear),
  };
}
