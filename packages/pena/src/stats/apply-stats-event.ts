import type { CheckStats, LocalStats, StatsEvent } from "./stats-model.js";

const NO_COUNTS: CheckStats = { strong: 0, hint: 0, fixed: 0, dismissed: 0 };

type CheckChange = readonly [name: string, counts: CheckStats];

/** Stops at the largest number the file can hold exactly. */
function add(a: number, b: number): number {
  return Math.min(a + b, Number.MAX_SAFE_INTEGER);
}

/** A measured number as a whole count from 0; NaN counts as 0. */
function toCount(value: number): number {
  return value > 0 ? Math.min(Math.round(value), Number.MAX_SAFE_INTEGER) : 0;
}

function addCounts(a: CheckStats, b: CheckStats): CheckStats {
  return {
    strong: add(a.strong, b.strong),
    hint: add(a.hint, b.hint),
    fixed: add(a.fixed, b.fixed),
    dismissed: add(a.dismissed, b.dismissed),
  };
}

function emptyStats(day: string): LocalStats {
  return {
    firstDay: day,
    lastDay: day,
    daysUsed: 1,
    checkRuns: 0,
    pagesChecked: 0,
    pagesWithoutFlags: 0,
    fixPreviews: 0,
    fixesSaved: 0,
    pairsAccepted: 0,
    pairsRejected: 0,
    lastIndex: undefined,
    checks: new Map(),
    teamGroups: NO_COUNTS,
  };
}

/** Only a later day counts, so a clock moved back changes nothing. */
function onDay(stats: LocalStats, day: string): LocalStats {
  return day > stats.lastDay
    ? { ...stats, lastDay: day, daysUsed: add(stats.daysUsed, 1) }
    : stats;
}

/**
 * The only place a check name enters the stats. A name that does not ship with
 * Tulis comes from the team's word list and may hold a customer's words, so
 * only its counts are kept.
 */
function countChecks(
  stats: LocalStats,
  changes: readonly CheckChange[],
  shippedChecks: ReadonlySet<string>,
): LocalStats {
  const checks = new Map(stats.checks);
  let teamGroups = stats.teamGroups;
  for (const [name, counts] of changes) {
    if (shippedChecks.has(name)) {
      checks.set(name, addCounts(checks.get(name) ?? NO_COUNTS, counts));
    } else {
      teamGroups = addCounts(teamGroups, counts);
    }
  }
  return { ...stats, checks, teamGroups };
}

/** The stats after one more event. `undefined` starts a new tally. */
export function applyStatsEvent(
  stats: LocalStats | undefined,
  event: StatsEvent,
  {
    day,
    shippedChecks,
  }: { readonly day: string; readonly shippedChecks: ReadonlySet<string> },
): LocalStats {
  const current = onDay(stats ?? emptyStats(day), day);
  switch (event.kind) {
    case "index":
      return {
        ...current,
        lastIndex: {
          elapsedMs: toCount(event.elapsedMs),
          docs: toCount(event.docs),
        },
      };
    case "check": {
      const clean = event.pages.filter((flags) => flags.length === 0).length;
      const changes = event.pages
        .flat()
        .map((flag): CheckChange => [
          flag.check,
          { ...NO_COUNTS, [flag.level]: 1 },
        ]);
      return countChecks(
        {
          ...current,
          checkRuns: add(current.checkRuns, 1),
          pagesChecked: add(current.pagesChecked, event.pages.length),
          pagesWithoutFlags: add(current.pagesWithoutFlags, clean),
        },
        changes,
        shippedChecks,
      );
    }
    case "fix-preview":
      return { ...current, fixPreviews: add(current.fixPreviews, 1) };
    case "fix-saved": {
      const changes = [...event.fixedByCheck].map(
        ([name, fixed]): CheckChange => [name, { ...NO_COUNTS, fixed }],
      );
      return countChecks(
        { ...current, fixesSaved: add(current.fixesSaved, 1) },
        changes,
        shippedChecks,
      );
    }
    case "dismiss":
      return countChecks(
        current,
        [[event.check, { ...NO_COUNTS, dismissed: 1 }]],
        shippedChecks,
      );
    case "pair-accepted":
      return { ...current, pairsAccepted: add(current.pairsAccepted, 1) };
    case "pair-rejected":
      return { ...current, pairsRejected: add(current.pairsRejected, 1) };
  }
}
