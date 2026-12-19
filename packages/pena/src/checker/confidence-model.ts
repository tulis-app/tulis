/** How strongly a flag is shown: strong is a highlight, hint is softer, hidden is not shown. */
export type ConfidenceLevel = "strong" | "hint" | "hidden";

/** The four things a flag's confidence is built from. */
export type ConfidenceInputName = "share" | "docs" | "recency" | "history";

/** One input that had something to say, with the weight it counted for. */
export interface ConfidenceInput {
  readonly name: ConfidenceInputName;
  /** 0 to 1. */
  readonly score: number;
  /** The input's weight from `tuning.confidenceWeights`. */
  readonly weight: number;
}

/** The edit direction the "How sure" line names: editors changed `from` to `to`. */
export interface HistoryFix {
  readonly from: string;
  readonly to: string;
  readonly commits: number;
}

/** A flag's confidence. Plain data. */
export interface Confidence {
  /** 0 to 1, the weighted mean of `inputs`. */
  readonly score: number;
  readonly level: ConfidenceLevel;
  /** Only the inputs that had something to say, in the order share, docs, recency, history. */
  readonly inputs: readonly ConfidenceInput[];
  /** The edit towards the house style with the most commits, when history has one. */
  readonly historyFix?: HistoryFix;
  /**
   * The team's dismissals of this flag's check ID, added up across every
   * writer's file. Present only when 1 or more; `score` and `level` already
   * include it.
   */
  readonly dismissals?: number;
}

/** Scores at or above `strong` are strong; below `hint` are hidden; the rest are hints. */
export interface LevelCutoffs {
  readonly strong: number;
  readonly hint: number;
}

/**
 * Each team dismissal of a check ID multiplies its flags' scores by this.
 * A starting value, to be tuned on the labelled precision set.
 */
export const DISMISSAL_SCORE_FACTOR = 0.9;

/**
 * A check ID the team has dismissed this many times in total is hidden,
 * whatever its score. A starting value, to be tuned on the labelled precision set.
 */
export const DISMISSALS_TO_HIDE = 5;

/** Team dismissals per check ID, added up across every writer's file. Missing means 0. */
export type DismissalTotals = ReadonlyMap<string, number>;

/**
 * Starting cut-offs, tuned later on the labelled precision set. `hint` is 0,
 * so no flag is hidden by score until tuning sets it (dismissals can still hide one).
 */
export const DEFAULT_LEVEL_CUTOFFS: LevelCutoffs = Object.freeze({
  strong: 0.75,
  hint: 0,
});
