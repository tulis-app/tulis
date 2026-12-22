import { readCacheJson, writeCacheText } from "../cache/cache-file.js";
import type { CacheLocation } from "../cache/cache-location.js";
import { fieldsOf, isCount } from "../cache/stored-json.js";
import { isCheckId } from "../check-id.js";
import type { VariantGroup } from "../config/variants-types.js";
import { knownCheckNames } from "../extract/known-check-names.js";
import { applyStatsEvent } from "./apply-stats-event.js";
import {
  STATS_VERSION,
  type CheckStats,
  type LocalStats,
  type StatsEvent,
} from "./stats-model.js";

/**
 * Beside the cache folder, not inside it: these counts can't be rebuilt, so a
 * cache rebuild must not delete them.
 */
export const STATS_PATH: readonly string[] = ["tulis", "stats.json"];

const MAX_STATS_BYTES = 1024 * 1024;
const MAX_CHECK_NAMES = 5000;
const DAY = /^\d{4}-\d{2}-\d{2}$/;

export type StatsRead =
  | { readonly kind: "missing" }
  | { readonly kind: "damaged" }
  | { readonly kind: "newer" }
  | { readonly kind: "found"; readonly stats: LocalStats };

/** A real calendar day: the round trip rejects a day such as 2026-02-30. */
function isDay(value: unknown): value is string {
  if (typeof value !== "string" || !DAY.test(value)) return false;
  const time = Date.parse(`${value}T00:00:00Z`);
  return !Number.isNaN(time) && new Date(time).toISOString().startsWith(value);
}

function parseCheckStats(value: unknown): CheckStats | undefined {
  const fields = fieldsOf(value, ["strong", "hint", "fixed", "dismissed"]);
  if (fields === undefined) return undefined;
  const { strong, hint, fixed, dismissed } = fields;
  if (
    !isCount(strong, 0) ||
    !isCount(hint, 0) ||
    !isCount(fixed, 0) ||
    !isCount(dismissed, 0)
  ) {
    return undefined;
  }
  return { strong, hint, fixed, dismissed };
}

function parseChecks(value: unknown): LocalStats["checks"] | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return undefined;
  }
  const entries: [string, unknown][] = Object.entries(value);
  if (entries.length > MAX_CHECK_NAMES) return undefined;
  const checks = new Map<string, CheckStats>();
  for (const [name, raw] of entries) {
    const counts = parseCheckStats(raw);
    if (!isCheckId(name) || counts === undefined) return undefined;
    checks.set(name, counts);
  }
  return checks;
}

function parseLastIndex(value: unknown): LocalStats["lastIndex"] {
  const fields = fieldsOf(value, ["elapsedMs", "docs"]);
  if (fields === undefined) return undefined;
  const { elapsedMs, docs } = fields;
  if (!isCount(elapsedMs, 0) || !isCount(docs, 0)) return undefined;
  return { elapsedMs, docs };
}

/** The stats a parsed stats.json holds, or undefined when any part is wrong. */
function toStats(value: unknown): LocalStats | undefined {
  const fields = fieldsOf(value, [
    "version",
    "firstDay",
    "lastDay",
    "daysUsed",
    "checkRuns",
    "pagesChecked",
    "pagesWithoutFlags",
    "fixPreviews",
    "fixesSaved",
    "pairsAccepted",
    "pairsRejected",
    "lastIndex",
    "checks",
    "teamGroups",
  ]);
  if (fields === undefined || fields["version"] !== STATS_VERSION) {
    return undefined;
  }
  const {
    firstDay,
    lastDay,
    daysUsed,
    checkRuns,
    pagesChecked,
    pagesWithoutFlags,
    fixPreviews,
    fixesSaved,
    pairsAccepted,
    pairsRejected,
  } = fields;
  const lastIndexRaw = fields["lastIndex"];
  const lastIndex =
    lastIndexRaw === null ? undefined : parseLastIndex(lastIndexRaw);
  const checks = parseChecks(fields["checks"]);
  const teamGroups = parseCheckStats(fields["teamGroups"]);
  if (
    !isDay(firstDay) ||
    !isDay(lastDay) ||
    firstDay > lastDay ||
    !isCount(daysUsed, 1) ||
    !isCount(checkRuns, 0) ||
    !isCount(pagesChecked, 0) ||
    !isCount(pagesWithoutFlags, 0) ||
    !isCount(fixPreviews, 0) ||
    !isCount(fixesSaved, 0) ||
    !isCount(pairsAccepted, 0) ||
    !isCount(pairsRejected, 0) ||
    (lastIndexRaw !== null && lastIndex === undefined) ||
    checks === undefined ||
    teamGroups === undefined
  ) {
    return undefined;
  }
  return {
    firstDay,
    lastDay,
    daysUsed,
    checkRuns,
    pagesChecked,
    pagesWithoutFlags,
    fixPreviews,
    fixesSaved,
    pairsAccepted,
    pairsRejected,
    lastIndex,
    checks,
    teamGroups,
  };
}

/** A later format may hold anything else, so only the version is looked at. */
function isNewer(value: unknown): boolean {
  if (typeof value !== "object" || value === null || !("version" in value)) {
    return false;
  }
  const { version } = value;
  return (
    typeof version === "number" &&
    Number.isInteger(version) &&
    version > STATS_VERSION
  );
}

/** Indented, because a writer may open the file. */
function toStatsText(stats: LocalStats): string {
  const byName = [...stats.checks].sort(([a], [b]) => (a < b ? -1 : 1));
  const stored = {
    version: STATS_VERSION,
    firstDay: stats.firstDay,
    lastDay: stats.lastDay,
    daysUsed: stats.daysUsed,
    checkRuns: stats.checkRuns,
    pagesChecked: stats.pagesChecked,
    pagesWithoutFlags: stats.pagesWithoutFlags,
    fixPreviews: stats.fixPreviews,
    fixesSaved: stats.fixesSaved,
    pairsAccepted: stats.pairsAccepted,
    pairsRejected: stats.pairsRejected,
    lastIndex: stats.lastIndex ?? null,
    checks: Object.fromEntries(byName),
    teamGroups: stats.teamGroups,
  };
  return `${JSON.stringify(stored, null, 2)}\n`;
}

/** A link on the way throws CacheError, as other cache reads do. */
export async function readStats(location: CacheLocation): Promise<StatsRead> {
  const read = await readCacheJson({ location }, STATS_PATH, MAX_STATS_BYTES);
  if (read.kind === "missing") return { kind: "missing" };
  if (read.kind === "bad") return { kind: "damaged" };
  if (isNewer(read.value)) return { kind: "newer" };
  const stats = toStats(read.value);
  return stats === undefined ? { kind: "damaged" } : { kind: "found", stats };
}

/** Adds one event. Returns "newer" and writes nothing when a newer Tulis wrote the file. */
export async function recordStats(options: {
  readonly location: CacheLocation;
  /** The shipped word list only, never the team's resolved groups. */
  readonly seeds: readonly VariantGroup[];
  readonly day: string;
  readonly event: StatsEvent;
}): Promise<"saved" | "newer"> {
  const { location, seeds, day, event } = options;
  // No lock: two commands finishing at the same moment may lose one count,
  // which is not worth making a command wait for another.
  const read = await readStats(location);
  if (read.kind === "newer") return "newer";
  const stats = applyStatsEvent(
    read.kind === "found" ? read.stats : undefined,
    event,
    { day, shippedChecks: knownCheckNames(seeds) },
  );
  await writeCacheText(
    { location },
    STATS_PATH,
    toStatsText(stats),
    MAX_STATS_BYTES,
    { durable: true },
  );
  return "saved";
}
