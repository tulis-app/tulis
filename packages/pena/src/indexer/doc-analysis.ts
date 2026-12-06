import type { ExtractionProblem } from "../extract/run-extractors.js";
import type { Observation } from "../extract/observation.js";
import type { MarkdownSyntax } from "../markdown/parse-markdown.js";
import type { PrepareSkipReason } from "../prepare/prepare-doc.js";
import type { StoredTemplate } from "../templates/template-types.js";

/**
 * What the indexer keeps about one blob. Plain JSON data (no Maps, Sets or
 * class instances), so the same value crosses the worker boundary and is
 * stored as the blob's cache entry. Never holds the doc's path: several
 * paths can share one blob.
 */
export type DocAnalysis = AnalysedDoc | SkippedAnalysis;

/** Most proper-noun keys kept for one title-case heading. */
export const MAX_TITLE_HEADING_KEYS = 50;

export interface AnalysedDoc {
  readonly kind: "analysed";
  readonly syntax: MarkdownSyntax;
  /** Top-level string fields, so doc types can be decided on every run. */
  readonly frontmatter: StoredFrontmatter | undefined;
  /**
   * Every built-in extractor's observations, in the runner's order, with
   * heading case decided without proper nouns.
   */
  readonly observations: readonly Observation[];
  /**
   * The `title` heading-case observations that learned proper nouns could
   * still drop, each with the words that decided it.
   */
  readonly titleHeadings: readonly TitleHeading[];
  /** countWordCase(doc) as [key, upper, lower] triples, sorted by key. */
  readonly wordCase: readonly WordCaseEntry[];
  /**
   * Each word key's most used written form, as [key, form, count, marked]
   * entries sorted by key (see countWordCaseAndForms). The form's
   * properNounKey equals the key; `marked` is the doc's uses of any marked
   * form of the key, `lower` its lower-case uses of the key, and `marked` is at least `count` when the form is marked.
   */
  readonly wordForms: readonly WordFormEntry[];
  readonly problems: readonly ExtractionProblem[];
  /**
   * The doc's prose sentences as templates, in document order, before
   * product names are known (see StoredTemplate). At most
   * MAX_TEMPLATES_PER_DOC.
   */
  readonly templates: readonly StoredTemplate[];
}

export interface SkippedAnalysis {
  readonly kind: "skipped";
  readonly syntax: MarkdownSyntax;
  readonly reason: PrepareSkipReason;
  /** Only for invalid-mdx and too-deep: the parser's safe message. */
  readonly message: string | undefined;
  readonly line: number | undefined;
  readonly column: number | undefined;
}

export interface StoredFrontmatter {
  readonly format: "yaml" | "toml";
  /** [key, value] pairs in source order. */
  readonly fields: readonly (readonly [string, string])[];
}

export interface TitleHeading {
  /** Index into AnalysedDoc.observations of a `heading.case.*` observation whose value is "title". */
  readonly observation: number;
  /**
   * properNounKey of every capitalised word, not at a phrase start, that
   * made the heading title case. No repeats, sorted, 1 to
   * MAX_TITLE_HEADING_KEYS keys, each at most MAX_PROPER_NOUN_KEY_LENGTH
   * characters. The heading stays title case unless every key is a learned
   * proper noun.
   */
  readonly keys: readonly string[];
}

export type WordCaseEntry = readonly [
  key: string,
  upper: number,
  lower: number,
];

export type WordFormEntry = readonly [
  key: string,
  form: string,
  count: number,
  marked: number,
  lower: number,
];
