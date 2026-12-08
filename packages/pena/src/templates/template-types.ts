import type { DocType } from "../doc-types/resolve-doc-type.js";
import type { SourceRange } from "../markdown/ignored-ranges.js";

/** A sentence needs at least this many word tokens (placeholders not counted) to become a template. */
export const MIN_TEMPLATE_WORDS = 3;

/** Longer template texts (in UTF-16 code units) are not patterns; the sentence is left out. */
export const MAX_TEMPLATE_LENGTH = 500;

/** Most templates kept for one doc; later sentences are left out. */
export const MAX_TEMPLATES_PER_DOC = 10_000;

/** The saved counts keep only templates used in at least this many docs across the repo. */
export const MIN_SAVED_TEMPLATE_DOCS = 2;

/**
 * Most templates kept in the repo scope: those used in the most docs, then by
 * hash. Keeps the saved index well under its file size limit (GitLab keeps
 * about 7,200).
 */
export const MAX_SAVED_TEMPLATES = 20_000;

/**
 * Most doc type rows kept over all doc types together. Rows are added
 * template by template in the repo order above; once the next template's rows
 * would pass the limit, no more rows are added (the templates stay in the
 * repo scope).
 */
export const MAX_SAVED_TEMPLATE_TYPE_ROWS = 100_000;

/**
 * One prose sentence as a template, before product names are known. Plain
 * JSON data: stored in the blob's cache entry, so it must never depend on
 * other docs.
 *
 * - `text`: the masked sentence with every run of whitespace turned into one
 *   space and no space at either end; built-in placeholders (`{CODE}`,
 *   `{UI}`, ...) stay as they are, and each variant group match is replaced
 *   by the group's placeholder (`{SIGN_IN}`). Product names are not masked
 *   yet. 1 to MAX_TEMPLATE_LENGTH code units.
 * - `line`: 1-based line of the sentence's first character in the source.
 * - `names`: flat list of [start, end) code-unit offsets into `text`
 *   (start1, end1, start2, end2, ...), one pair per word token that holds at
 *   least one upper-case letter and is not part of a group placeholder.
 *   Ascending, not overlapping. Settling turns those whose properNounKey is a
 *   product name into `{PRODUCT}`.
 * - `start`, `end`: the sentence's [start, end) code-unit offsets into the
 *   parsed source (the doc text without a leading byte order mark), so
 *   evidence can quote the sentence as written.
 */
export type StoredTemplate = readonly [
  text: string,
  line: number,
  names: readonly number[],
  start: number,
  end: number,
];

/** Anything that says whether a properNounKey is a product name (a Set, or the properNounForms Map). */
export interface ProductNames {
  has(key: string): boolean;
}

/** One settled template's totals in one scope. */
export interface TemplateCount {
  /** The settled template text. */
  readonly text: string;
  /** Sentences that use it. */
  readonly uses: number;
  /** Doc paths that use it at least once. */
  readonly docs: number;
}

/**
 * Template totals keyed by templateHash(text). Only templates used in at
 * least MIN_SAVED_TEMPLATE_DOCS docs across the repo are kept, in every
 * scope, at most MAX_SAVED_TEMPLATES of them and at most
 * MAX_SAVED_TEMPLATE_TYPE_ROWS doc type rows in all. Every map is sorted by
 * key, so output is deterministic.
 */
export interface TemplateCounts {
  readonly repo: ReadonlyMap<string, TemplateCount>;
  /** By doc type name. A doc of type none counts in the repo only. */
  readonly docTypes: ReadonlyMap<string, ReadonlyMap<string, TemplateCount>>;
}

/** One analysed doc path's templates, as counting reads them. */
export interface TemplateDoc {
  readonly docType: DocType;
  readonly templates: readonly StoredTemplate[];
}

/** The check ID of rewrite suggestions; ignore comments name it to silence them. */
export const TEMPLATE_REWRITE_CHECK = "template.rewrite";

/** Most candidates one word index lookup returns (the closest first). */
export const MAX_TEMPLATE_CANDIDATES = 50;

/** One template in the word index. */
export interface IndexedTemplate {
  /** templateHash(text), the key in the TemplateCounts maps. */
  readonly hash: string;
  /** The settled template text. */
  readonly text: string;
  /** templateWords(text): the word keys, in order. */
  readonly words: readonly string[];
}

/** One template that holds a word, and how many times it holds it. */
export interface TemplatePosting {
  /** Position in TemplateWordIndex.templates. */
  readonly template: number;
  /** How many of the template's words have this key (at least 1). */
  readonly count: number;
}

/**
 * Word index over one scope's templates, for near-match candidate lookup.
 * Built in memory from the saved counts when a page is checked; never saved.
 */
export interface TemplateWordIndex {
  /** Every template of the scope, in the order of the counts map (by hash). */
  readonly templates: readonly IndexedTemplate[];
  /** Word key to the templates that hold it, in ascending template position. */
  readonly postings: ReadonlyMap<string, readonly TemplatePosting[]>;
}

/** A template that could be within the allowed number of word edits of a sentence. */
export interface TemplateCandidate {
  readonly hash: string;
  readonly text: string;
  /** The template's word keys, in order. */
  readonly words: readonly string[];
  /** Word keys the sentence and the template share, counted with repeats (min of the two counts per key, summed). */
  readonly sharedWords: number;
}

/** Word edits above this rank as equal among near matches (keeps the distance cheap). */
export const MAX_RANKED_WORD_EDITS = 10;

/** How a template keeps every word of a writer's sentence (from compareKeptWords). */
export interface KeptWords {
  /** Words the template adds: template length minus sentence length (0 or more). */
  readonly addedWords: number;
  /** True when the sentence's words are not in the template in the same order. */
  readonly reordered: boolean;
}

/** Settings for the near-match decision. */
export interface NearMatchOptions {
  /** Most words a template may add to the sentence (tuning.templateMaxEditDistance, 0 to 5). */
  readonly maxAddedWords: number;
  /** Docs a template needs to count as common (config.minDocs), after leaving out the page's own prod copy. */
  readonly minDocs: number;
}

/** A common template that keeps every word of the writer's sentence. */
export interface NearMatch {
  /** templateHash(text). */
  readonly hash: string;
  /** The settled template text. */
  readonly text: string;
  /** Sentences that use it, not counting the page's own prod copy. */
  readonly uses: number;
  /** Docs that use it, not counting the page's own prod copy. */
  readonly docs: number;
  /** Words the template adds to the writer's words. */
  readonly addedWords: number;
  /** True when the template puts the writer's words in another order. */
  readonly reordered: boolean;
  /** Word edit distance between the two, at most MAX_RANKED_WORD_EDITS + 1. */
  readonly wordEdits: number;
}

/**
 * The near-match decision for one settled sentence: "exact" when it already
 * is a common template (no flag), "near" with the best match, or "none".
 */
export type NearMatchResult =
  | {
      readonly kind: "exact";
      readonly hash: string;
      readonly uses: number;
      readonly docs: number;
    }
  | { readonly kind: "near"; readonly match: NearMatch }
  | { readonly kind: "none" };

/** One placeholder in a page sentence's settled template, and where the writer's words for it sit. */
export interface TemplateSlot {
  /** The placeholder exactly as it appears in the settled text: "{PRODUCT}", "{CODE}", "{SIGN_IN}". */
  readonly placeholder: string;
  /**
   * What the writer wrote there, as offsets into the parsed source (the page
   * text without a leading byte order mark). For a merged product name, from
   * the first word's start to the last word's end.
   */
  readonly range: SourceRange;
  /** Set only when a variant group matched here: the group's id (VariantGroup.id). */
  readonly groupId?: string;
}

/**
 * One page sentence as a settled template, with the writer's words for each
 * placeholder. Built for the page being checked, never stored.
 */
export interface PageSentenceTemplate {
  /** Exactly settleTemplate(<the StoredTemplate buildTemplates makes>, productNames). */
  readonly text: string;
  /** 1-based line of the sentence's first character. */
  readonly line: number;
  /** The sentence, as offsets into the parsed source. */
  readonly range: SourceRange;
  /** One per placeholder in `text`, in the order they appear there. */
  readonly slots: readonly TemplateSlot[];
  /**
   * True when, inside the sentence's source range, every token that is not
   * covered by a slot reads in the source exactly as its token text, and the
   * source between consecutive tokens outside slots is whitespace only. So
   * links, emphasis, entities, escapes and HTML outside slots make it false.
   * A rewrite rebuilds the words outside slots from the template, so it is
   * only safe for a plain sentence.
   */
  readonly plain: boolean;
}
