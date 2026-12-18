import { readCommitDate } from "../git/commit-date.js";
import type { GitRunner } from "../git/git-runner.js";
import { readLastChangedDates } from "../git/last-changed.js";
import { checkObjectId } from "../git/ref-name.js";
import { sortByPath } from "./list-docs.js";
import {
  MIN_RECENCY_WEIGHT,
  type DocWeights,
  type Recency,
} from "./recency-model.js";

export const DEFAULT_RECENCY_TIME_LIMIT_MS = 10_000;
export const DEFAULT_RECENCY_MAX_COMMITS = 50_000;

const SECONDS_PER_DAY = 86_400;
const MAX_HALF_LIFE_DAYS = 36_500;

function isValidHalfLife(halfLifeDays: number): boolean {
  return (
    Number.isInteger(halfLifeDays) &&
    halfLifeDays >= 1 &&
    halfLifeDays <= MAX_HALF_LIFE_DAYS
  );
}

function checkLimit(name: string, value: number): void {
  if (!Number.isInteger(value) || value < 1) {
    throw new Error(`${name} must be an integer of 1 or more`);
  }
}

/** Weight of a doc that last changed `ageSeconds` before the prod commit. */
export function recencyWeight(
  ageSeconds: number,
  halfLifeDays: number,
): number {
  if (!isValidHalfLife(halfLifeDays)) {
    throw new Error(
      `halfLifeDays must be an integer from 1 to ${String(MAX_HALF_LIFE_DAYS)}`,
    );
  }
  if (!Number.isFinite(ageSeconds)) {
    throw new Error("ageSeconds must be a finite number");
  }
  // A doc's commit can be dated after the prod commit when clocks differ.
  if (ageSeconds <= 0) {
    return 1;
  }
  return Math.max(
    MIN_RECENCY_WEIGHT,
    0.5 ** (ageSeconds / (halfLifeDays * SECONDS_PER_DAY)),
  );
}

export interface ReadDocWeightsOptions {
  readonly prodCommit: string;
  readonly paths: ReadonlySet<string>;
  readonly halfLifeDays: number;
  /** From isShallowRepository, checked by the caller. */
  readonly shallow: boolean;
  /** Integer, 1 or more. Default DEFAULT_RECENCY_TIME_LIMIT_MS. */
  readonly timeLimitMs?: number;
  /** Integer, 1 or more. Default DEFAULT_RECENCY_MAX_COMMITS. */
  readonly maxCommits?: number;
}

function equalWeights(reason: "shallow-clone" | "no-history" | "unavailable") {
  const recency: Recency = { kind: "equal", reason };
  const result: DocWeights = { recency, weights: new Map() };
  return result;
}

/** The prod commit's committer time in Unix seconds, or undefined when git can't give it. */
async function readProdSeconds(
  runner: GitRunner,
  prodCommit: string,
): Promise<number | undefined> {
  try {
    const milliseconds = Date.parse(await readCommitDate(runner, prodCommit));
    return Number.isFinite(milliseconds) ? milliseconds / 1000 : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Gives every doc path its recency weight for one prod commit. Age is the prod
 * commit's committer time minus the doc's last-change committer time, never the
 * machine's clock. A path with no date of its own gets the oldest date found.
 *
 * Rejects with Error, before git runs, only for bad options. Never rejects for a
 * git or output problem: every doc then counts the same (`kind: "equal"`).
 */
export async function readDocWeights(
  runner: GitRunner,
  options: ReadDocWeightsOptions,
): Promise<DocWeights> {
  const { prodCommit, paths, halfLifeDays, shallow } = options;
  const timeLimitMs = options.timeLimitMs ?? DEFAULT_RECENCY_TIME_LIMIT_MS;
  const maxCommits = options.maxCommits ?? DEFAULT_RECENCY_MAX_COMMITS;
  checkObjectId(prodCommit);
  if (!isValidHalfLife(halfLifeDays)) {
    throw new Error(
      `halfLifeDays must be an integer from 1 to ${String(MAX_HALF_LIFE_DAYS)}`,
    );
  }
  checkLimit("timeLimitMs", timeLimitMs);
  checkLimit("maxCommits", maxCommits);

  if (shallow) {
    return equalWeights("shallow-clone");
  }
  if (paths.size === 0) {
    return {
      recency: { kind: "weighted", halfLifeDays, complete: true },
      weights: new Map(),
    };
  }

  const prodSeconds = await readProdSeconds(runner, prodCommit);
  if (prodSeconds === undefined) {
    return equalWeights("unavailable");
  }

  const found = await readLastChangedDates(runner, prodCommit, paths, {
    timeLimitMs,
    maxCommits,
  });
  if (found.status === "unavailable") {
    return equalWeights("unavailable");
  }
  if (found.dates.size === 0) {
    return equalWeights(
      found.status === "complete" ? "no-history" : "unavailable",
    );
  }

  let oldest = Infinity;
  for (const date of found.dates.values()) {
    oldest = Math.min(oldest, date);
  }
  let everyPathDated = true;
  const weights = new Map<string, number>();
  for (const { path } of sortByPath([...paths].map((path) => ({ path })))) {
    const own = found.dates.get(path);
    if (own === undefined) {
      everyPathDated = false;
    }
    weights.set(
      path,
      recencyWeight(prodSeconds - (own ?? oldest), halfLifeDays),
    );
  }
  return {
    recency: {
      kind: "weighted",
      halfLifeDays,
      complete: found.status === "complete" && everyPathDated,
    },
    weights,
  };
}
