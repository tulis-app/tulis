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
}

/** Scores at or above `strong` are strong; below `hint` are hidden; the rest are hints. */
export interface LevelCutoffs {
  readonly strong: number;
  readonly hint: number;
}

/**
 * Starting cut-offs, tuned later on the labelled precision set. `hint` is 0,
 * so no flag is hidden until tuning sets it.
 */
export const DEFAULT_LEVEL_CUTOFFS: LevelCutoffs = Object.freeze({
  strong: 0.75,
  hint: 0,
});
