// Learns a folder and then looks for word pairs in it. Reading past edits takes
// a while, so that part of the look is left outside the folder's turns, where no
// check waits for it. Runs in the worker.
import type { FolderIndexer } from "./folder-indexer.js";
import type { FolderTurns } from "./folder-turns.js";
import type { IndexOutcome } from "./messages.js";
import type { Progress } from "./progress-throttle.js";

export interface FolderLearning {
  /**
   * Learns the folder and opens the look for word pairs, both in the folder's
   * turn, then leaves the rest of the look running. Never rejects.
   */
  learn(
    folder: string,
    onProgress?: (progress: Progress) => void,
  ): Promise<IndexOutcome>;
  /** Settles when the last look for word pairs in this folder has ended; at once when there is none. */
  discovered(folder: string): Promise<void>;
  /** The same for the last look in every folder. */
  allDiscovered(): Promise<void>;
}

export function createFolderLearning(options: {
  readonly indexer: Pick<FolderIndexer, "index">;
  readonly turns: FolderTurns;
  /** The first part of a look. Gives the rest, or undefined when it failed. */
  readonly discover: (
    folder: string,
  ) => Promise<(() => Promise<void>) | undefined>;
}): FolderLearning {
  const { indexer, turns, discover } = options;
  // The last look for word pairs in each folder.
  const looks = new Map<string, Promise<void>>();

  function discovered(folder: string): Promise<void> {
    return looks.get(folder) ?? Promise.resolve();
  }

  async function open(
    folder: string,
  ): Promise<(() => Promise<void>) | undefined> {
    try {
      return await discover(folder);
    } catch {
      // The folder is learned either way.
      return undefined;
    }
  }

  async function finish(rest: () => Promise<void>): Promise<void> {
    try {
      await rest();
    } catch {
      // The folder is learned either way.
    }
  }

  return {
    discovered,
    async allDiscovered() {
      await Promise.all(looks.values());
    },
    learn(folder, onProgress) {
      return turns.run(folder, async () => {
        // A look that still runs could save its older index over the new one.
        await discovered(folder);
        const outcome = await indexer.index(folder, onProgress);
        if (outcome.kind !== "indexed") return outcome;
        const rest = await open(folder);
        // Not awaited, so that the folder's turn ends without it.
        if (rest !== undefined) looks.set(folder, finish(rest));
        return outcome;
      });
    },
  };
}
