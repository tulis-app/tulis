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
  /**
   * Asks for an open folder to be learned again, even while it is being
   * learned: the team's files may have changed since that began. Undefined for
   * a folder that isn't open.
   */
  readonly relearn: (folder: string) => Promise<void> | undefined;
};

export function indexOpenFolders(
  index: IndexFolder,
  log: Pick<LogOutputChannel, "info" | "warn">,
): OpenFolders {
  // The latest request for each open folder. A removed folder has none, so
  // its result is not logged.
  const latest = new Map<string, { readonly name: string }>();
  // The folders that are being learned now.
  const running = new Map<string, Promise<void>>();

  async function learn(
    path: string,
    request: { readonly name: string },
  ): Promise<void> {
    let outcome: HostOutcome | undefined;
    try {
      outcome = await index(path);
    } catch {
      outcome = { kind: "failed", problem: "other", errorName: undefined };
    }
    if (latest.get(path) !== request) return;
    if (outcome === undefined || outcome.kind === "stopped") return;
    const line = outcomeLine(request.name, outcome);
    log[line.level](line.text);
  }

  function add(folder: WorkspaceFolder): void {
    if (folder.uri.scheme !== "file") return;
    const path = folder.uri.fsPath;
    // VS Code can list a folder and then report it as added as well.
    if (latest.has(path)) return;
    void begin(path, folder.name);
  }

  function begin(path: string, name: string): Promise<void> {
    const request = { name };
    latest.set(path, request);
    const done: Promise<void> = learn(path, request).finally(() => {
      // A newer request may have taken this one's place.
      if (running.get(path) === done) running.delete(path);
    });
    running.set(path, done);
    return done;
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
    relearn: (folder) => {
      const open = latest.get(folder);
      return open === undefined ? undefined : begin(folder, open.name);
    },
    dispose: () => {
      latest.clear();
      running.clear();
      listener.dispose();
    },
  };
}
