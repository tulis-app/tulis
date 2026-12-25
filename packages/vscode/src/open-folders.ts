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

export function indexOpenFolders(
  index: IndexFolder,
  log: Pick<LogOutputChannel, "info" | "warn">,
): Pick<Disposable, "dispose"> {
  // The latest request for each open folder. A removed folder has none, so
  // its result is not logged.
  const latest = new Map<string, symbol>();

  async function add(folder: WorkspaceFolder): Promise<void> {
    if (folder.uri.scheme !== "file") return;
    const path = folder.uri.fsPath;
    // VS Code can list a folder and then report it as added as well.
    if (latest.has(path)) return;
    const request = Symbol();
    latest.set(path, request);
    let outcome: HostOutcome | undefined;
    try {
      outcome = await index(path);
    } catch {
      outcome = { kind: "failed", problem: "other", errorName: undefined };
    }
    if (latest.get(path) !== request) return;
    if (outcome === undefined || outcome.kind === "stopped") return;
    const line = outcomeLine(folder.name, outcome);
    log[line.level](line.text);
  }

  const listener = workspace.onDidChangeWorkspaceFolders((change) => {
    // Removed first, in case a folder is in both lists.
    for (const { uri } of change.removed) {
      if (uri.scheme === "file") latest.delete(uri.fsPath);
    }
    for (const folder of change.added) void add(folder);
  });
  for (const folder of workspace.workspaceFolders ?? []) void add(folder);

  return {
    dispose: () => {
      latest.clear();
      listener.dispose();
    },
  };
}
