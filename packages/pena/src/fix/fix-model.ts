import type { CheckFlag, TemplateRewrite } from "../checker/check-model.js";
import type { SourceRange } from "../markdown/ignored-ranges.js";

/** One replacement in a page. */
export interface FixEdit {
  /** Offsets into the parsed source, like Observation.range. */
  readonly range: SourceRange;
  /** The text that replaces the range. */
  readonly text: string;
  /** The flag's check ID, or TEMPLATE_REWRITE_CHECK for a sentence rewrite. */
  readonly checkId: string;
}

/** Why `tulis fix` leaves a flag or a rewrite for a person. */
export type FixLeftReason =
  | "no-automatic-fix"
  | "overlaps-another-fix"
  /** Its range can't be used, or its sentence is not on one line as written. */
  | "cannot-place"
  /** The page already says what the fix would write. */
  | "already-written";

/** What `tulis fix` does with one shown flag or rewrite. */
export interface FixItem {
  readonly subject: CheckFlag | TemplateRewrite;
  /** "inside-rewrite": a flag that a sentence rewrite already covers. */
  readonly status: "fixed" | "inside-rewrite" | "left";
  /** Set only when the status is "left". */
  readonly reason: FixLeftReason | undefined;
  /** The edits that fix it; empty unless the status is "fixed". */
  readonly edits: readonly FixEdit[];
}

/** What `tulis fix` can change on a checked page. */
export interface PageFixPlan {
  /** Sorted by range.start; never overlapping. */
  readonly edits: readonly FixEdit[];
  /** Shown flags and rewrites that the edits fix; one flag may need several edits. */
  readonly fixed: number;
  /** The fixed flags and rewrites by check name; the values add up to `fixed`. */
  readonly fixedByCheck: ReadonlyMap<string, number>;
  /** Shown flags and rewrites that no edit fixes. */
  readonly left: number;
  /** One for each shown flag and rewrite, in page order. */
  readonly items: readonly FixItem[];
}

/** One run of changed lines. */
export interface FixHunk {
  /** 1-based line of the first removed line (for a pure insertion: the line before which it goes). */
  readonly beforeStart: number;
  /** Removed lines, without line endings. */
  readonly before: readonly string[];
  /** 1-based line of the first added line in the fixed text. */
  readonly afterStart: number;
  /** Added lines, without line endings. */
  readonly after: readonly string[];
}
