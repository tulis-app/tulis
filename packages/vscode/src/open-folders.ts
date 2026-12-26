// Has each open folder indexed, and logs what came of it.
import {
  workspace,
  type Disposable,
  type LogOutputChannel,
  type WorkspaceFolder,
} from "vscode";
import type { HostOutcome } from "./engine-host.js";
import { outcomeLine } from "./log-text.js";
import type { Progress } from "./worker/progress-throttle.js";

/** Undefined when Tulis was closed before the folder could be asked for. */
export type IndexFolder = (
  folder: string,
  onProgress: (progress: Progress) => void,
) => Promise<HostOutcome | undefined>;

/** A learning that ended well, of a folder that is still open. */
export type Learned = (
  folder: WorkspaceFolder["uri"],
  outcome: Extract<HostOutcome, { kind: "indexed" }>,
) => void;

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
  /**
   * How far the folder's learning has got. Undefined unless it is being learned
   * and numbers have come.
   */
  readonly progress: (folder: string) => Progress | undefined;
  /** Called each time what `progress` gives, or a learning's end, changes. */
  readonly onDidChange: (listener: (folder: string) => void) => {
    dispose(): void;
  };
};

export function indexOpenFolders(
  index: IndexFolder,
  log: Pick<LogOutputChannel, "info" | "warn">,
  learned?: Learned,
): OpenFolders {
  // The latest request for each open folder. A removed folder has none, so
  // its result is not logged.
  const latest = new Map<
    string,
    { readonly name: string; readonly uri: WorkspaceFolder["uri"] }
  >();
  // The folders that are being learned now.
  const running = new Map<string, Promise<void>>();
  // How far the latest request of each folder has got.
  const numbers = new Map<string, Progress>();
  const listeners = new Set<(folder: string) => void>();

  function changed(folder: string): void {
    for (const listener of [...listeners]) listener(folder);
  }

  async function learn(
    path: string,
    request: {
      readonly name: string;
      readonly uri: WorkspaceFolder["uri"];
    },
  ): Promise<void> {
    let outcome: HostOutcome | undefined;
    try {
      outcome = await index(path, (progress) => {
        // A newer request, or removing the folder, ends an older one's say.
        if (latest.get(path) !== request) return;
        numbers.set(path, progress);
        changed(path);
      });
    } catch {
      outcome = { kind: "failed", problem: "other", errorName: undefined };
    }
    if (latest.get(path) !== request) return;
    if (outcome === undefined || outcome.kind === "stopped") return;
    const line = outcomeLine(request.name, outcome);
    log[line.level](line.text);
    if (outcome.kind === "indexed") learned?.(request.uri, outcome);
  }

  function add(folder: WorkspaceFolder): void {
    if (folder.uri.scheme !== "file") return;
    const path = folder.uri.fsPath;
    // VS Code can list a folder and then report it as added as well.
    if (latest.has(path)) return;
    void begin(path, folder.name, folder.uri);
  }

  function begin(
    path: string,
    name: string,
    uri: WorkspaceFolder["uri"],
  ): Promise<void> {
    const request = { name, uri };
    latest.set(path, request);
    const hadNumbers = numbers.delete(path);
    const done: Promise<void> = learn(path, request).finally(() => {
      // A newer request may have taken this one's place.
      if (running.get(path) !== done) return;
      running.delete(path);
      numbers.delete(path);
      changed(path);
    });
    running.set(path, done);
    // After the new request is in place, for the listeners to see it.
    if (hadNumbers) changed(path);
    return done;
  }

  const listener = workspace.onDidChangeWorkspaceFolders((change) => {
    // Removed first, in case a folder is in both lists.
    for (const { uri } of change.removed) {
      if (uri.scheme !== "file") continue;
      latest.delete(uri.fsPath);
      running.delete(uri.fsPath);
      numbers.delete(uri.fsPath);
      changed(uri.fsPath);
    }
    for (const folder of change.added) add(folder);
  });
  for (const folder of workspace.workspaceFolders ?? []) add(folder);

  return {
    learning: (folder) => running.get(folder),
    relearn: (folder) => {
      const open = latest.get(folder);
      return open === undefined
        ? undefined
        : begin(folder, open.name, open.uri);
    },
    progress: (folder) => numbers.get(folder),
    onDidChange(listener) {
      listeners.add(listener);
      return {
        dispose: () => {
          listeners.delete(listener);
        },
      };
    },
    dispose: () => {
      latest.clear();
      running.clear();
      numbers.clear();
      listeners.clear();
      listener.dispose();
    },
  };
}
