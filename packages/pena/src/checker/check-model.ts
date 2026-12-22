import type { Observation } from "../extract/observation.js";
import type { SourceRange } from "../markdown/ignored-ranges.js";
import type { ReportDimension } from "../report/report-model.js";
import type { NearMatch } from "../templates/template-types.js";
import type { Confidence } from "./confidence-model.js";

/** Why a check used whole-repo counts instead of the page's doc type. */
export type RepoFallbackReason =
  /** The page has no doc type. */
  | "no-doc-type"
  /** The page's doc type has no analysed docs in prod. */
  | "doc-type-not-in-prod"
  /** The doc type has too few docs to decide this check. */
  | "too-few-docs-in-doc-type";

/** Which counts a check was decided on. */
export type CountsScope =
  | { readonly kind: "doc-type"; readonly docType: string }
  | { readonly kind: "repo"; readonly reason: RepoFallbackReason };

/** The winner rule's result for one check, and the counts it used. */
export interface CheckVerdict {
  readonly dimension: string;
  readonly scope: CountsScope;
  /** decideDimension on the chosen counts, so report and checker agree. */
  readonly decision: ReportDimension;
  /** The term the team chose for this check. It wins whatever `decision` says; `decision` still holds what the counts say. Absent when the counts decide. */
  readonly teamChoice?: string;
}

/** A writer's choice that differs from a clear winner or from the team's chosen term. */
export interface CheckFlag {
  readonly observation: Observation;
  /** The team's chosen term when `verdict.teamChoice` is set, otherwise `verdict.decision.winner`; never the observation's value. */
  readonly winner: string;
  readonly verdict: CheckVerdict;
  /** How sure Tulis is about this flag. */
  readonly confidence: Confidence;
  /**
   * The text to put in place of the flagged words, when Tulis can say:
   * for word-choice checks (`term.`), the winner with the writer's word
   * ending (rewriteTerm). Absent for every other check.
   */
  readonly suggestion?: string;
}

export { TEMPLATE_REWRITE_CHECK } from "../templates/template-types.js";

/** A page sentence that nearly follows a common sentence pattern, and the rewrite. */
export interface TemplateRewrite {
  /** The writer's sentence, as offsets into the parsed source (like Observation.range). */
  readonly range: SourceRange;
  /** 1-based line of range.start. */
  readonly line: number;
  /** The writer's sentence: source text, whitespace runs collapsed to one space, trimmed. */
  readonly text: string;
  /** The suggested sentence: the matched template with the writer's words filled back in. */
  readonly rewrite: string;
  /** The common template it matched, with counts that leave out the page's own prod copy. */
  readonly match: NearMatch;
  /** How sure Tulis is about this suggestion. */
  readonly confidence: Confidence;
}

/** A check the page uses that has no clear convention or too few docs. */
export interface UndecidedCheck {
  readonly verdict: CheckVerdict;
  /** The page's own observations in this check, in page order. */
  readonly observations: readonly Observation[];
}

/** What checking one page's observations found. */
export interface CheckOutcome {
  /** In the order of the observations given. */
  readonly flags: readonly CheckFlag[];
  /** Status "no-clear-convention", sorted by dimension. */
  readonly noClearConvention: readonly UndecidedCheck[];
  /** Status "too-few-docs" (after any fallback), sorted by dimension. */
  readonly tooFewDocs: readonly UndecidedCheck[];
}

/** A place in the page text as the writer has it. */
export interface PagePosition {
  /** 1-based line. */
  readonly line: number;
  /** 1-based column, counted in UTF-16 code units, as editors count. */
  readonly column: number;
}

/** Where a flag sits in the page; `end` is the position just after its last character. */
export interface PageRange {
  readonly start: PagePosition;
  readonly end: PagePosition;
}
