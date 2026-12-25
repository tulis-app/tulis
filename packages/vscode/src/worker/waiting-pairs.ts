// The saved word pairs that still wait for an answer, read the same way for
// listing them and for answering one.
import {
  currentPendingGroups,
  findCacheLocation,
  readSavedPendingGroups,
  toSafeText,
  type PendingGroup,
} from "@tulis/pena";
import type { OpenedRepo } from "./open-folder.js";

/** The longest word the saved list holds. */
const WORD = { maxLength: 200 };

/**
 * The best supported first. None before any were saved. The cache is not
 * opened, because opening it after the team's words changed would empty it.
 */
export async function readWaitingPairs({
  repo,
  team,
}: OpenedRepo): Promise<readonly PendingGroup[]> {
  const saved = await readSavedPendingGroups(
    await findCacheLocation(repo.runner),
  );
  return saved === undefined
    ? []
    : currentPendingGroups(saved, repo.groups, team.rejected).groups;
}

export function shownWords({ words }: PendingGroup): [string, string] {
  return [toSafeText(words[0], WORD), toSafeText(words[1], WORD)];
}
