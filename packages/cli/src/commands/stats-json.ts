/**
 * The fields `tulis stats --format json` prints. Built one by one from the
 * parsed stats, never from the file, so nothing else in it can get out.
 */
import type { CheckStats, LocalStats } from "@tulis/pena";
import { plainCheckName } from "../messages.js";
import { compareCheckRows } from "../stats-messages.js";

/** Each count by name. */
function countFields({ strong, hint, fixed, dismissed }: CheckStats) {
  return { strong, hint, fixed, dismissed };
}

function checkFields(checks: LocalStats["checks"]) {
  return [...checks]
    .map(([checkId, counts]) => ({
      checkId,
      name: plainCheckName(checkId),
      ...countFields(counts),
    }))
    .sort(compareCheckRows);
}

/**
 * `stats` is undefined when none are kept yet. The team files' warnings can
 * quote the team's own words, so only how many there are is given.
 */
export function statsFields(
  stats: LocalStats | undefined,
  teamFileWarnings: number,
): Record<string, unknown> {
  const lastIndex = stats?.lastIndex;
  return {
    status: stats === undefined ? "none" : "found",
    firstDay: stats?.firstDay ?? null,
    lastDay: stats?.lastDay ?? null,
    daysUsed: stats?.daysUsed ?? null,
    checkRuns: stats?.checkRuns ?? null,
    pagesChecked: stats?.pagesChecked ?? null,
    pagesWithoutFlags: stats?.pagesWithoutFlags ?? null,
    fixPreviews: stats?.fixPreviews ?? null,
    fixesSaved: stats?.fixesSaved ?? null,
    pairsAccepted: stats?.pairsAccepted ?? null,
    pairsRejected: stats?.pairsRejected ?? null,
    lastIndex:
      lastIndex === undefined
        ? null
        : { elapsedMs: lastIndex.elapsedMs, docs: lastIndex.docs },
    checks: stats === undefined ? [] : checkFields(stats.checks),
    teamGroups: stats === undefined ? null : countFields(stats.teamGroups),
    teamFileWarnings,
  };
}
