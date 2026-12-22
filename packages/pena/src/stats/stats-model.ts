/** The shape of the stats file. */
export const STATS_VERSION = 1;

export interface CheckStats {
  readonly strong: number;
  readonly hint: number;
  readonly fixed: number;
  readonly dismissed: number;
}

/**
 * The tally kept on the writer's own machine. A writer may share it, so it
 * holds only counts, check names that ship with Tulis and two calendar days.
 */
export interface LocalStats {
  /** "YYYY-MM-DD", the writer's local days. */
  readonly firstDay: string;
  readonly lastDay: string;
  /** At least 1. */
  readonly daysUsed: number;
  readonly checkRuns: number;
  readonly pagesChecked: number;
  readonly pagesWithoutFlags: number;
  readonly fixPreviews: number;
  readonly fixesSaved: number;
  readonly pairsAccepted: number;
  readonly pairsRejected: number;
  readonly lastIndex:
    { readonly elapsedMs: number; readonly docs: number } | undefined;
  /** By check name; only names that ship with Tulis. */
  readonly checks: ReadonlyMap<string, CheckStats>;
  /** Every check from the team's own word groups, together. */
  readonly teamGroups: CheckStats;
}

export type StatsEvent =
  | {
      readonly kind: "index";
      readonly elapsedMs: number;
      readonly docs: number;
    }
  /** One entry per page that was checked (not pages that were skipped); each lists its shown flags. */
  | {
      readonly kind: "check";
      readonly pages: readonly (readonly {
        readonly check: string;
        readonly level: "strong" | "hint";
      }[])[];
    }
  | { readonly kind: "fix-preview" }
  | {
      readonly kind: "fix-saved";
      readonly fixedByCheck: ReadonlyMap<string, number>;
    }
  | { readonly kind: "dismiss"; readonly check: string }
  | { readonly kind: "pair-accepted" }
  | { readonly kind: "pair-rejected" };
