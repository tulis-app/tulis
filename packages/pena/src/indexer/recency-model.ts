/** Why every doc counts the same in one index run. */
export type RecencySkipReason =
  /** Every file would carry the date of the clone's boundary commit. */
  | "shallow-clone"
  /** The prod commit has no parent here, so every doc has the same date. */
  | "no-history"
  /** Git could not read the dates. */
  | "unavailable";

/** How the docs were weighted in one index run. Plain data, saved with the index. */
export type Recency =
  | {
      readonly kind: "weighted";
      /** `tuning.recencyHalfLifeDays` from the config the run used. */
      readonly halfLifeDays: number;
      /** False when the date read stopped at its time or commit limit, so some docs got the oldest date found. */
      readonly complete: boolean;
    }
  | { readonly kind: "equal"; readonly reason: RecencySkipReason };

/** Each doc path's weight for one index run. */
export interface DocWeights {
  readonly recency: Recency;
  /**
   * Doc path to weight, each in [MIN_RECENCY_WEIGHT, 1]. Empty when
   * `recency.kind` is "equal"; a path that is not in the map weighs 1.
   */
  readonly weights: ReadonlyMap<string, number>;
}

/** The least a doc can weigh, so a very old doc still counts a little and a share never divides zero by zero. */
export const MIN_RECENCY_WEIGHT = 0.001;
