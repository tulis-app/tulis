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
