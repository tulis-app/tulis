// Has each open folder indexed, and logs what came of it.
import {
  workspace,
  type Disposable,
  type LogOutputChannel,
  type WorkspaceFolder,
} from "vscode";
import type { HostOutcome } from "./engine-host.js";
import { outcomeLine } from "./log-text.js";

/** Undefined when Tulis was closed before the folder could be asked for. */
export type IndexFolder = (folder: string) => Promise<HostOutcome | undefined>;

export type OpenFolders = Pick<Disposable, "dispose"> & {
  /**
   * Settles when the folder's learning ends. Undefined when none is running.
   */
  readonly learning: (folder: string) => Promise<void> | undefined;
};

export function indexOpenFolders(
  index: IndexFolder,
  log: Pick<LogOutputChannel, "info" | "warn">,
): OpenFolders {
  // The latest request for each open folder. A removed folder has none, so
  // its result is not logged.
  const latest = new Map<string, symbol>();
  // The folders that are being learned now.
  const running = new Map<string, Promise<void>>();

  async function learn(
    name: string,
    path: string,
    request: symbol,
  ): Promise<void> {
    let outcome: HostOutcome | undefined;
    try {
      outcome = await index(path);
    } catch {
      outcome = { kind: "failed", problem: "other", errorName: undefined };
    }
    if (latest.get(path) !== request) return;
    if (outcome === undefined || outcome.kind === "stopped") return;
    const line = outcomeLine(name, outcome);
    log[line.level](line.text);
  }

  function add(folder: WorkspaceFolder): void {
    if (folder.uri.scheme !== "file") return;
    const path = folder.uri.fsPath;
    // VS Code can list a folder and then report it as added as well.
    if (latest.has(path)) return;
    const request = Symbol();
    latest.set(path, request);
    const done: Promise<void> = learn(folder.name, path, request).finally(
      () => {
        // A folder that was removed and added again has a newer one.
        if (running.get(path) === done) running.delete(path);
      },
    );
    running.set(path, done);
  }

  const listener = workspace.onDidChangeWorkspaceFolders((change) => {
    // Removed first, in case a folder is in both lists.
    for (const { uri } of change.removed) {
      if (uri.scheme !== "file") continue;
      latest.delete(uri.fsPath);
      running.delete(uri.fsPath);
    }
    for (const folder of change.added) add(folder);
  });
  for (const folder of workspace.workspaceFolders ?? []) add(folder);

  return {
    learning: (folder) => running.get(folder),
    dispose: () => {
      latest.clear();
      running.clear();
      listener.dispose();
    },
  };
}
