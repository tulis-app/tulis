import type { Recency } from "../indexer/recency-model.js";

/**
 * The house style report as plain data: what Pena learned from prod, with
 * counts and evidence pointers. The report model builds it from the index,
 * the evidence picker fills in the pointers, and the renderers turn it into
 * Markdown or JSON. Values and doc type names are internal names or text
 * from the repo; only the renderers decide how they are shown.
 */

/** JSON report format version; removing or changing a field bumps it. */
export const REPORT_SCHEMA_VERSION = 1;
/** Most evidence pointers kept for one value. */
export const MAX_EVIDENCE_PER_VALUE = 5;
/** Most values listed for one dimension; the rest are summed. */
export const MAX_VALUES_SHOWN = 10;
/** Most common H2 sections listed for one scope. */
export const MAX_SECTIONS_SHOWN = 10;
/** Share of a scope's docs a section needs to be listed as common. */
export const MIN_SECTION_SHARE = 0.1;
/** The dimension shown as common sections instead of as a convention. */
export const SECTIONS_DIMENSION = "shape.sections";

/**
 * Checks Tulis shows in the report but never flags on a page, and never
 * lists as undecided. The counts are still recorded.
 */
export const REPORT_ONLY_CHECKS: ReadonlySet<string> = new Set([
  "code.lang-tag",
]);

/** True when the dimension is shown in the report only (exact match). */
export function isReportOnly(dimension: string): boolean {
  return REPORT_ONLY_CHECKS.has(dimension);
}

/** One place in prod that shows a value. */
export interface EvidencePointer {
  /** Repo-relative path with `/` separators. */
  readonly file: string;
  /** 1-based line. */
  readonly line: number;
}

/**
 * convention: the top value has at least `threshold` of the weighted
 * observations (each doc's observations count by its recency weight) and
 * appears in at least `minDocs` docs, with no tie at the top.
 * too-few-docs: too little data to judge.
 * no-clear-convention: enough data, but no value wins.
 */
export type ConventionStatus =
  "convention" | "no-clear-convention" | "too-few-docs";

export interface ReportValue {
  readonly value: string;
  readonly observations: number;
  readonly docs: number;
  /** This value's recency weight / the dimension's total weight, 0 to 1. */
  readonly share: number;
  /** In path order; empty until evidence is attached, and for values that get none. */
  readonly evidence: readonly EvidencePointer[];
  /**
   * For the note syntaxes github-alert, hugo-shortcode and directive: the
   * marker as the repo writes it (for example `> [!note]`), read from the
   * first evidence pointer. Undefined otherwise. Markdown only.
   */
  readonly spelling: string | undefined;
}

export interface ReportDimension {
  readonly dimension: string;
  readonly status: ConventionStatus;
  /** The winning value; only when status is "convention". */
  readonly winner: string | undefined;
  /** The term the team chose for this check; `status` and `winner` still say what the counts say. Absent when the counts decide. */
  readonly teamChoice?: string;
  /** Observations across every value, including those not listed. */
  readonly totalObservations: number;
  /** Distinct docs with any observation in this dimension. */
  readonly docs: number;
  /** Most weight first, then most observations, then most docs, then value name; at most MAX_VALUES_SHOWN. */
  readonly values: readonly ReportValue[];
  /** Values left out past MAX_VALUES_SHOWN, and their observations. */
  readonly otherValues: number;
  readonly otherObservations: number;
}

export interface CommonSection {
  /** The H2 name as the extractor recorded it (lower case). */
  readonly name: string;
  /**
   * The name as shown: proper noun capitals restored and the first letter
   * upper case. A `{{% heading "key" %}}` name is kept as is.
   */
  readonly displayName: string;
  readonly docs: number;
  /** docs / the scope's docs, 0 to 1. */
  readonly share: number;
}

export interface ReportScope {
  /** Analysed docs in this scope. */
  readonly docs: number;
  /** Every dimension except SECTIONS_DIMENSION, by dimension name. */
  readonly dimensions: readonly ReportDimension[];
  readonly commonSections: readonly CommonSection[];
}

export interface DocTypeRuleAssignment {
  /** 1-based position in `docTypes.rules`, as writers count. */
  readonly rule: number;
  /** The rule's include globs, from config. */
  readonly include: readonly string[];
  readonly docs: number;
}

export interface ReportDocType {
  readonly type: string;
  readonly docs: number;
  readonly assignedBy: {
    readonly frontmatter: number;
    readonly folder: number;
    /** By rule number. */
    readonly rules: readonly DocTypeRuleAssignment[];
  };
  /** False when docs < tuning.docTypeMinDocs: the type uses whole-repo counts. */
  readonly ownCounts: boolean;
  /**
   * Dimensions whose status or winner differs from the repo's, by dimension
   * name. A type dimension with too few docs never counts as a difference.
   * Empty when ownCounts is false.
   */
  readonly differences: readonly ReportDimension[];
  /** Empty when ownCounts is false. */
  readonly commonSections: readonly CommonSection[];
}

export interface ReportTotals {
  /** Doc paths listed in prod. */
  readonly listedDocs: number;
  readonly analysedDocs: number;
  readonly skipped: number;
  readonly nonEnglish: number;
  readonly tooLarge: number;
  readonly missing: number;
  /** Analysed docs with no doc type; they count in the repo only. */
  readonly untypedDocs: number;
}

/** One check a chosen term covers, with how the docs write it today. */
export interface TeamTermPlace {
  readonly dimension: string;
  /** Docs that use the chosen term here. */
  readonly termDocs: number;
  /** Docs that use any word of the group here. */
  readonly docs: number;
}

/** A term the team chose in .tulis/variants.yaml. */
export interface TeamTerm {
  readonly groupId: string;
  readonly term: string;
  /** In dimension order: before a noun, then elsewhere, or the group's one check. */
  readonly places: readonly TeamTermPlace[];
  /** True when the counts alone would now give the same result, so the line can go. */
  readonly settled: boolean;
}

export interface HouseStyleReport {
  readonly prod: {
    /** The branch asked for, for example "main". */
    readonly branch: string;
    /** The full ref used, for example "refs/remotes/origin/main". */
    readonly ref: string;
    /** Full commit ID. */
    readonly commit: string;
    /** Committer date of the prod commit, ISO 8601 as git prints %cI. */
    readonly committedAt: string;
  };
  readonly settings: {
    readonly threshold: number;
    readonly minDocs: number;
    readonly docTypeMinDocs: number;
    readonly frontmatterKey: string | undefined;
  };
  /** How the docs were weighted by when they last changed. */
  readonly recency: Recency;
  readonly totals: ReportTotals;
  /** Set when analysedDocs < minDocs; the report still lists what it found. */
  readonly tooFewDocs:
    { readonly found: number; readonly needed: number } | undefined;
  /** Repo dimensions with status "convention" that the team did not choose. */
  readonly conventionCount: number;
  /** In the order of the word groups given. */
  readonly teamTerms: readonly TeamTerm[];
  readonly repo: ReportScope;
  /** Most docs first, then type name. */
  readonly docTypes: readonly ReportDocType[];
  /** Analysed doc paths whose stored analysis could not be read for evidence. */
  readonly evidenceUnavailableDocs: number;
}

export type EvidenceScope =
  | { readonly kind: "repo" }
  | { readonly kind: "doc-type"; readonly type: string };

/** One value that needs evidence pointers. */
export interface EvidenceRequest {
  readonly scope: EvidenceScope;
  readonly dimension: string;
  readonly value: string;
}

export interface CollectedEvidence {
  /** Up to MAX_EVIDENCE_PER_VALUE pointers from distinct docs, spread over folders first (one doc per folder, then the rest), in the order picked; empty when none were found or the request was not collected. */
  get(request: EvidenceRequest): readonly EvidencePointer[];
  /** The note marker as written at the first pointer (see ReportValue.spelling); undefined when not asked for or not readable. */
  getSpelling(request: EvidenceRequest): string | undefined;
  /** Analysed doc paths whose stored analysis was missing or unreadable. */
  readonly unavailableDocs: number;
}
