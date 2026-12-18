import { MAX_CANDIDATE_PAIRS, MAX_SWAP_EXAMPLES } from "./history-model.js";
import type {
  CandidatePair,
  GroupSwaps,
  SwapDirection,
  SwapEvidence,
  SwapPlace,
  SwapResult,
} from "./history-model.js";

/** Separator that cannot be in a swap spelling. */
const KEY_SEPARATOR = "\0";

/** Code unit order, never a locale. */
function compareText(a: string, b: string): number {
  if (a < b) {
    return -1;
  }
  return a > b ? 1 : 0;
}

function directionKey(direction: SwapDirection): string {
  return direction.from + KEY_SEPARATOR + direction.to;
}

function mergeDirections(
  older: readonly SwapDirection[],
  newer: readonly SwapDirection[],
): SwapDirection[] {
  const byKey = new Map<string, SwapDirection>();
  for (const direction of older) {
    byKey.set(directionKey(direction), { ...direction });
  }
  for (const direction of newer) {
    const key = directionKey(direction);
    const existing = byKey.get(key);
    if (existing === undefined) {
      byKey.set(key, { ...direction });
    } else {
      byKey.set(key, {
        from: existing.from,
        to: existing.to,
        swaps: existing.swaps + direction.swaps,
        commits: existing.commits + direction.commits,
        newestTime: Math.max(existing.newestTime, direction.newestTime),
      });
    }
  }
  return [...byKey.values()].sort(
    (a, b) =>
      b.swaps - a.swaps ||
      compareText(a.from, b.from) ||
      compareText(a.to, b.to),
  );
}

function mergeExamples(
  older: readonly SwapPlace[],
  newer: readonly SwapPlace[],
): SwapPlace[] {
  return [...newer, ...older]
    .slice(0, MAX_SWAP_EXAMPLES)
    .map((place) => ({ ...place }));
}

function mergeEvidence(older: SwapEvidence, newer: SwapEvidence): SwapEvidence {
  return {
    directions: mergeDirections(older.directions, newer.directions),
    commits: older.commits + newer.commits,
    examples: mergeExamples(older.examples, newer.examples),
  };
}

function copyEvidence(evidence: SwapEvidence): SwapEvidence {
  return {
    directions: evidence.directions.map((d) => ({ ...d })),
    commits: evidence.commits,
    examples: evidence.examples.map((place) => ({ ...place })),
  };
}

function totalSwaps(evidence: SwapEvidence): number {
  return evidence.directions.reduce((sum, d) => sum + d.swaps, 0);
}

function mergeGroups(
  older: readonly GroupSwaps[],
  newer: readonly GroupSwaps[],
  groupIds: readonly string[],
): GroupSwaps[] {
  const olderById = new Map<string, GroupSwaps>();
  for (const group of older) {
    olderById.set(group.groupId, group);
  }
  const newerById = new Map<string, GroupSwaps>();
  for (const group of newer) {
    newerById.set(group.groupId, group);
  }
  const merged: GroupSwaps[] = [];
  const done = new Set<string>();
  for (const groupId of groupIds) {
    if (done.has(groupId)) {
      continue;
    }
    done.add(groupId);
    const before = olderById.get(groupId);
    const after = newerById.get(groupId);
    if (before !== undefined && after !== undefined) {
      merged.push({ groupId, ...mergeEvidence(before, after) });
    } else if (before !== undefined) {
      merged.push({ groupId, ...copyEvidence(before) });
    } else if (after !== undefined) {
      merged.push({ groupId, ...copyEvidence(after) });
    }
  }
  return merged;
}

function pairKey(pair: CandidatePair): string {
  return pair.words[0] + KEY_SEPARATOR + pair.words[1];
}

function mergeCandidates(
  older: readonly CandidatePair[],
  newer: readonly CandidatePair[],
): CandidatePair[] {
  const olderByKey = new Map<string, CandidatePair>();
  for (const pair of older) {
    olderByKey.set(pairKey(pair), pair);
  }
  const merged: CandidatePair[] = [];
  const used = new Set<string>();
  for (const pair of newer) {
    const key = pairKey(pair);
    const before = olderByKey.get(key);
    used.add(key);
    const words: readonly [string, string] = [pair.words[0], pair.words[1]];
    merged.push({
      words,
      ...(before === undefined
        ? copyEvidence(pair)
        : mergeEvidence(before, pair)),
    });
  }
  for (const pair of older) {
    if (!used.has(pairKey(pair))) {
      merged.push({
        words: [pair.words[0], pair.words[1]],
        ...copyEvidence(pair),
      });
    }
  }
  return merged;
}

/**
 * Same as mergeSwapResults with the number of candidate pairs to keep given.
 * Exists so tests can reach the limit without making thousands of pairs.
 */
export function mergeSwapResultsWithLimit(
  older: SwapResult,
  newer: SwapResult,
  groupIds: readonly string[],
  maxPairs: number,
): SwapResult {
  const candidates = mergeCandidates(older.candidates, newer.candidates);
  const swapCounts = new Map<CandidatePair, number>();
  for (const pair of candidates) {
    swapCounts.set(pair, totalSwaps(pair));
  }
  candidates.sort(
    (a, b) =>
      b.commits - a.commits ||
      (swapCounts.get(b) ?? 0) - (swapCounts.get(a) ?? 0) ||
      compareText(a.words[0], b.words[0]) ||
      compareText(a.words[1], b.words[1]),
  );
  let cutOff = 0;
  for (const pair of candidates.slice(maxPairs)) {
    cutOff += swapCounts.get(pair) ?? 0;
  }
  return {
    groups: mergeGroups(older.groups, newer.groups, groupIds),
    candidates: candidates.slice(0, maxPairs),
    pairsOverLimit: older.pairsOverLimit + newer.pairsOverLimit + cutOff,
    inCode: older.inCode + newer.inCode,
    inMarkup: older.inMarkup + newer.inMarkup,
  };
}

/**
 * Adds the swaps of a newer pass to those of earlier passes. groupIds is the
 * order of the current groups; a group not in it is dropped. Pure.
 */
export function mergeSwapResults(
  older: SwapResult,
  newer: SwapResult,
  groupIds: readonly string[],
): SwapResult {
  return mergeSwapResultsWithLimit(older, newer, groupIds, MAX_CANDIDATE_PAIRS);
}
