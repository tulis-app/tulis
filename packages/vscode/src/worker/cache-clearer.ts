// Deletes a folder's saved cache. Runs in the worker.
import { clearSavedData, findCacheLocation } from "@tulis/pena";
import type { FolderLearning } from "./folder-learning.js";
import type { ExclusiveTurns } from "./folder-turns.js";
import type { ClearOutcome, WorkerSetup } from "./messages.js";
import { failed, failureFor, findRepo } from "./open-folder.js";

export interface CacheClearer {
  /** Never rejects. */
  clear(folder: string): Promise<ClearOutcome>;
}

/** Never rejects. No team file is read, so a broken one stops nothing. */
async function clearOnce(
  setup: WorkerSetup,
  folder: string,
): Promise<ClearOutcome> {
  try {
    const found = await findRepo(setup, folder);
    if (found === undefined) {
      return failed("not-a-repo");
    }
    const location = await findCacheLocation(found.runner);
    const { cache } = await clearSavedData(location, { stats: false });
    return { kind: "cleared", had: cache };
  } catch (error) {
    return failureFor(error);
  }
}

export function createCacheClearer(
  setup: WorkerSetup,
  turns: ExclusiveTurns,
  learning: Pick<FolderLearning, "allDiscovered">,
): CacheClearer {
  return {
    clear(folder) {
      // Two folders can share one cache, so no folder's work runs beside this.
      return turns.alone(async () => {
        // A look that still runs could save its older answer over the cleared
        // cache.
        await learning.allDiscovered();
        return clearOnce(setup, folder);
      });
    },
  };
}
