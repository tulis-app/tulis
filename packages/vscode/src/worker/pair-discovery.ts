// Reads past edits and works out the word pairs to ask about, after a folder
// was learned. Runs in the worker.
import {
  buildIndex,
  runHistoryPass,
  updatePendingGroups,
  type BuiltIndex,
} from "@tulis/pena";
import type { WorkerSetup } from "./messages.js";
import { openFolder, type OpenedRepo } from "./open-folder.js";

/** Never rejects. */
async function readPastEdits(
  { repo, team }: OpenedRepo,
  index: BuiltIndex,
): Promise<void> {
  const { runner, config, groups } = repo;
  try {
    try {
      await runHistoryPass({
        runner,
        config,
        groups,
        prodCommit: index.prod.commit,
      });
    } catch {
      // The docs' sentence patterns can still suggest pairs.
    }
    await updatePendingGroups({
      runner,
      config,
      groups,
      rejected: team.rejected,
      templates: index.templates,
    });
  } catch {
    // Nobody waits for this, and the next time the folder is learned tries again.
  }
}

/**
 * Opens the repo and builds its index, which has to happen in the folder's
 * turn: an index built with older word groups must not be saved after a newer
 * one. Gives the slower rest of the look, which needs no turn. Never rejects;
 * undefined when the docs could not be read.
 */
export async function openDiscovery(
  setup: WorkerSetup,
  folder: string,
): Promise<(() => Promise<void>) | undefined> {
  try {
    const opened = await openFolder(setup, folder);
    if (opened === undefined) return undefined;
    const { runner, config, groups } = opened.repo;
    const index = await buildIndex({ runner, config, groups });
    return () => readPastEdits(opened, index);
  } catch {
    return undefined;
  }
}
