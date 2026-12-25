import { createFolderTurns, type FolderTurns } from "../worker/folder-turns.js";

/** The queues made for tests, with the folders each was given work for. */
const used = new Map<FolderTurns, Set<string>>();

/** A folder's queue for tests, where no folder is still being learned. */
export function makeTurns(): FolderTurns {
  const turns = createFolderTurns({ settled: () => Promise.resolve() });
  const folders = new Set<string>();
  used.set(turns, folders);
  return {
    run(folder, work, after) {
      folders.add(folder);
      return turns.run(folder, work, after);
    },
  };
}

/**
 * Waits for work that nothing else waits for, such as counting. Windows can't
 * delete a repo while git still runs in it, so this comes before the cleanup.
 */
export async function allTurnsDone(): Promise<void> {
  // Twice, because work in one queue can add work to another.
  for (let round = 0; round < 2; round += 1) {
    for (const [turns, folders] of used) {
      for (const folder of folders) {
        await turns.run(folder, () => Promise.resolve());
      }
    }
  }
  used.clear();
}
