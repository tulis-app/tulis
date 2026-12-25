// One piece of work per folder at a time, so that a folder's index is never
// built twice at once. Runs in the worker.
import type { FolderIndexer } from "./folder-indexer.js";

/**
 * The one key for every save of a decision. The dismisser and the answerer
 * share it, so that two decisions are never written at once.
 */
export const SAVES_KEY = "saves";

export interface FolderTurns {
  /**
   * Runs `work` once the folder is learned and all work asked for before it in
   * this folder is done. `after` is part of the same turn, but the result does
   * not wait for it.
   */
  run<T>(
    folder: string,
    work: () => Promise<T>,
    after?: (result: T) => Promise<void> | undefined,
  ): Promise<T>;
}

export function createFolderTurns(
  learning: Pick<FolderIndexer, "settled">,
): FolderTurns {
  // For each folder, what its next piece of work has to wait for.
  const turns = new Map<string, Promise<unknown>>();
  return {
    run(folder, work, after) {
      const result = (turns.get(folder) ?? Promise.resolve()).then(async () => {
        // Learning the folder and working in it at once would build its index
        // twice.
        await learning.settled(folder);
        return work();
      });
      // A failure is for whoever asked; it must not stop the folder's later work.
      turns.set(
        folder,
        result
          .then((value) => after?.(value))
          .catch(() => {
            // Already handled by the caller, or nothing to handle.
          }),
      );
      return result;
    },
  };
}
