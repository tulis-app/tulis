import type { ConfidenceWeights } from "../config/config-types.js";
import type { SynonymGroup, VariantGroup } from "../config/variants-types.js";
import type { GroupSwaps, SwapDirection } from "../history/history-model.js";
import type { Recency } from "../indexer/recency-model.js";
import type { NearMatch } from "../templates/template-types.js";
import type { CheckVerdict } from "./check-model.js";
import { TEMPLATE_REWRITE_CHECK } from "../templates/template-types.js";
import {
  DEFAULT_LEVEL_CUTOFFS,
  DISMISSALS_TO_HIDE,
  DISMISSAL_SCORE_FACTOR,
  type Confidence,
  type ConfidenceInput,
  type ConfidenceLevel,
  type DismissalTotals,
  type HistoryFix,
  type LevelCutoffs,
} from "./confidence-model.js";

/**
 * Docs that earn the full docs score. A starting value, to be tuned on the
 * labelled precision set.
 */
export const FULL_CONFIDENCE_DOCS = 50;

/**
 * How many points of score one point of share trend is worth: newer docs
 * favouring the winner by 10 points give the full recency score. A starting
 * value, to be tuned on the labelled precision set.
 */
export const RECENCY_TREND_SCALE = 5;

export interface ConfidenceContext {
  readonly weights: ConfidenceWeights;
  readonly threshold: number;
  readonly minDocs: number;
  readonly recency: Recency;
  readonly groups: readonly VariantGroup[];
  /** Stored history evidence for the current groups; absent when there is none to use. */
  readonly groupSwaps?: readonly GroupSwaps[];
  /** Defaults to DEFAULT_LEVEL_CUTOFFS. */
  readonly cutoffs?: LevelCutoffs;
  /** The team's dismissals per check ID; absent or missing means none. */
  readonly dismissals?: DismissalTotals;
}

/** What history says about one flag: a score, and the edit to name when there is one. */
interface HistoryEvidence {
  readonly score: number;
  readonly fix?: HistoryFix;
}

/** Keeps a score in 0 to 1; a value that is not a number counts as 0. */
function clamp01(value: number): number {
  if (Number.isNaN(value)) {
    return 0;
  }
  return Math.min(1, Math.max(0, value));
}

/** The level a score gets: strong at or above `strong`, hidden below `hint`, else hint. */
export function levelFor(
  score: number,
  cutoffs: LevelCutoffs,
): ConfidenceLevel {
  if (score >= cutoffs.strong) {
    return "strong";
  }
  if (score < cutoffs.hint) {
    return "hidden";
  }
  return "hint";
}

/** How far the winner's share is above the bar a convention needs. */
function shareScore(winnerShare: number, threshold: number): number {
  if (threshold >= 1) {
    return 1;
  }
  return clamp01((winnerShare - threshold) / (1 - threshold));
}

/** How many docs use the winner, on a log scale from `minDocs` to FULL_CONFIDENCE_DOCS. */
function docsScore(winnerDocs: number, minDocs: number): number {
  // A minimum below 1 doc would make the log scale break; a doc count is never below 1 anyway.
  const least = Math.max(minDocs, 1);
  if (least >= FULL_CONFIDENCE_DOCS) {
    return 1;
  }
  if (winnerDocs <= 0) {
    return 0;
  }
  return clamp01(
    Math.log(winnerDocs / least) / Math.log(FULL_CONFIDENCE_DOCS / least),
  );
}

/** Whether newer docs favour the winner more (above 0.5) or less (below 0.5) than all docs do. */
function recencyScore(winnerShare: number, rawShare: number): number {
  return clamp01(0.5 + (winnerShare - rawShare) * RECENCY_TREND_SCALE);
}

/** The group a word-check dimension belongs to, by the names the word extractors write. */
function findGroup(
  dimension: string,
  groups: readonly VariantGroup[],
): VariantGroup | undefined {
  return groups.find((group) => {
    const base = "term." + group.id;
    if (group.kind === "synonym") {
      return (
        dimension === base ||
        dimension === base + ".before-noun" ||
        dimension === base + ".elsewhere"
      );
    }
    return dimension === base + ".verb" || dimension === base + ".noun";
  });
}

/** True when the direction sits between two of the group's current variants. */
function isCurrentDirection(
  direction: SwapDirection,
  group: SynonymGroup,
): boolean {
  return (
    group.variants.includes(direction.from) &&
    group.variants.includes(direction.to)
  );
}

/** The better fix: more commits, then more swaps, then `from` in code unit order. */
function isBetterFix(a: SwapDirection, b: SwapDirection): boolean {
  if (a.commits !== b.commits) {
    return a.commits > b.commits;
  }
  if (a.swaps !== b.swaps) {
    return a.swaps > b.swaps;
  }
  return a.from < b.from;
}

function synonymHistory(
  group: SynonymGroup,
  entry: GroupSwaps,
  winner: string,
): HistoryEvidence | undefined {
  let towards = 0;
  let away = 0;
  let best: SwapDirection | undefined;
  for (const direction of entry.directions) {
    if (!isCurrentDirection(direction, group)) {
      continue;
    }
    if (direction.to === winner) {
      towards += direction.commits;
      if (best === undefined || isBetterFix(direction, best)) {
        best = direction;
      }
    } else if (direction.from === winner) {
      away += direction.commits;
    }
  }
  if (towards + away === 0) {
    return undefined;
  }
  const score = (towards + 1) / (towards + away + 2);
  if (best === undefined || best.commits <= 0) {
    return { score };
  }
  return {
    score,
    fix: { from: best.from, to: best.to, commits: best.commits },
  };
}

/** Both directions of a verb and noun are normal edits, so history only shows editors care. */
function verbNounHistory(entry: GroupSwaps): HistoryEvidence | undefined {
  const commits = entry.commits;
  if (commits <= 0) {
    return undefined;
  }
  return { score: 0.5 + (0.5 * commits) / (commits + 2) };
}

function historyEvidence(
  verdict: CheckVerdict,
  winner: string,
  context: ConfidenceContext,
): HistoryEvidence | undefined {
  if (context.groupSwaps === undefined) {
    return undefined;
  }
  const group = findGroup(verdict.dimension, context.groups);
  if (group === undefined) {
    return undefined;
  }
  const entry = context.groupSwaps.find((swaps) => swaps.groupId === group.id);
  if (entry === undefined) {
    return undefined;
  }
  return group.kind === "synonym"
    ? synonymHistory(group, entry, winner)
    : verbNounHistory(entry);
}

/** Weighted mean of the inputs, or the plain mean when their weights add up to 0. */
function combine(inputs: readonly ConfidenceInput[]): number {
  if (inputs.length === 0) {
    return 0;
  }
  let weighted = 0;
  let totalWeight = 0;
  let plain = 0;
  for (const input of inputs) {
    weighted += input.weight * input.score;
    totalWeight += input.weight;
    plain += input.score;
  }
  const mean = totalWeight > 0 ? weighted / totalWeight : plain / inputs.length;
  return clamp01(mean);
}

/** How often the team dismissed this check ID; anything that is not 1 or more counts as none. */
function dismissalsFor(checkId: string, context: ConfidenceContext): number {
  const total = context.dismissals?.get(checkId);
  return total !== undefined && total >= 1 ? total : 0;
}

/**
 * Builds the confidence from the inputs, then lowers it by the team's
 * dismissals of the flag's check ID. At DISMISSALS_TO_HIDE the flag is hidden
 * whatever its score. The inputs are never changed.
 */
function build(
  inputs: readonly ConfidenceInput[],
  context: ConfidenceContext,
  historyFix: HistoryFix | undefined,
  checkId: string,
): Confidence {
  const dismissals = dismissalsFor(checkId, context);
  const score =
    dismissals === 0
      ? combine(inputs)
      : combine(inputs) * DISMISSAL_SCORE_FACTOR ** dismissals;
  const cutoffs = context.cutoffs ?? DEFAULT_LEVEL_CUTOFFS;
  const level =
    dismissals >= DISMISSALS_TO_HIDE ? "hidden" : levelFor(score, cutoffs);
  return {
    score,
    level,
    inputs,
    ...(historyFix === undefined ? {} : { historyFix }),
    ...(dismissals === 0 ? {} : { dismissals }),
  };
}

/**
 * How sure Tulis is about one flag. The verdict must be a convention (a flag
 * only exists then); anything else is a programming mistake and throws.
 */
export function scoreVerdict(
  verdict: CheckVerdict,
  context: ConfidenceContext,
): Confidence {
  const decision = verdict.decision;
  const winner = decision.winner;
  if (decision.status !== "convention" || winner === undefined) {
    throw new Error("Only a convention can be scored.");
  }
  // The winner is always the top value, and the top value is always listed.
  const entry = decision.values.find((value) => value.value === winner);
  if (entry === undefined) {
    throw new Error("The winner is missing from the values.");
  }
  const winnerShare = entry.share;
  const { weights } = context;

  const inputs: ConfidenceInput[] = [
    {
      name: "share",
      score: shareScore(winnerShare, context.threshold),
      weight: weights.share,
    },
    {
      name: "docs",
      score: docsScore(entry.docs, context.minDocs),
      weight: weights.docs,
    },
  ];

  if (context.recency.kind === "weighted") {
    const rawShare =
      decision.totalObservations > 0
        ? entry.observations / decision.totalObservations
        : winnerShare;
    inputs.push({
      name: "recency",
      score: recencyScore(winnerShare, rawShare),
      weight: weights.recency,
    });
  }

  const history = historyEvidence(verdict, winner, context);
  if (history !== undefined) {
    inputs.push({
      name: "history",
      score: clamp01(history.score),
      weight: weights.history,
    });
  }
  return build(inputs, context, history?.fix, verdict.dimension);
}

/** How sure Tulis is about a sentence pattern suggestion: the docs input alone. */
export function scoreRewrite(
  match: NearMatch,
  context: ConfidenceContext,
): Confidence {
  const inputs: ConfidenceInput[] = [
    {
      name: "docs",
      score: docsScore(match.docs, context.minDocs),
      weight: context.weights.docs,
    },
  ];
  return build(inputs, context, undefined, TEMPLATE_REWRITE_CHECK);
}
