import { dropIgnoredObservations } from "../extract/check-ignores.js";
import type { ExtractorRegistry } from "../extract/registry.js";
import { runExtractors } from "../extract/run-extractors.js";
import { titleDecidingKeys } from "../headings/heading-case.js";
import { namesForHeading } from "../headings/heading-case-extractor.js";
import { headingUnits } from "../headings/heading-units.js";
import {
  countWordCaseAndForms,
  MAX_PROPER_NOUN_KEY_LENGTH,
} from "../headings/proper-nouns.js";
import {
  MAX_FRONTMATTER_VALUE_LENGTH,
  type FrontmatterData,
} from "../markdown/frontmatter-data.js";
import type { IgnoreWarning } from "../markdown/ignored-ranges.js";
import type { MarkdownSyntax } from "../markdown/parse-markdown.js";
import type { ProductNameMatcher } from "../markdown/product-names.js";
import { prepareDoc, type PreparedDoc } from "../prepare/prepare-doc.js";
import {
  buildTemplates,
  type TemplateTerms,
} from "../templates/build-templates.js";
import {
  MAX_TITLE_HEADING_KEYS,
  type DocAnalysis,
  type StoredFrontmatter,
  type TitleHeading,
  type WordCaseEntry,
  type WordFormEntry,
} from "./doc-analysis.js";

export interface AnalyseOptions {
  /** Built once from createBuiltInExtractors({ groups }) with no properNouns. */
  readonly registry: ExtractorRegistry;
  readonly productNames?: ProductNameMatcher;
  /** Built once from the same groups as the registry (createTemplateTerms). */
  readonly templateTerms: TemplateTerms;
}

function storeFrontmatter(
  data: FrontmatterData | undefined,
): StoredFrontmatter | undefined {
  if (data === undefined) return undefined;
  // The stored entry check refuses keys over the value limit, so such a field
  // is left out rather than making the whole analysis unreadable.
  const fields = [...data.fields].filter(
    ([key]) => key.length <= MAX_FRONTMATTER_VALUE_LENGTH,
  );
  return { format: data.format, fields };
}

function rangeKey(level: string, start: number, end: number): string {
  return level + ":" + String(start) + ":" + String(end);
}

/** The heading units' deciding keys, by level and range. */
function decidingKeysByRange(doc: PreparedDoc): Map<string, string[]> {
  const byRange = new Map<string, string[]>();
  for (const unit of headingUnits(doc)) {
    const key = rangeKey(unit.level, unit.range.start, unit.range.end);
    if (!byRange.has(key))
      byRange.set(
        key,
        titleDecidingKeys(unit.tokens, namesForHeading(doc, unit.tokens)),
      );
  }
  return byRange;
}

/** A key longer than the limit can never be learned, so such a heading is left out. */
function canBeLearned(keys: readonly string[]): boolean {
  return (
    keys.length > 0 &&
    keys.length <= MAX_TITLE_HEADING_KEYS &&
    keys.every((key) => key.length <= MAX_PROPER_NOUN_KEY_LENGTH)
  );
}

function byKey(a: readonly [string, ...unknown[]], b: typeof a): number {
  // Plain string order (UTF-16 code units), never locale order.
  return a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0;
}

function wordEntries(doc: PreparedDoc): {
  readonly wordCase: WordCaseEntry[];
  readonly wordForms: WordFormEntry[];
} {
  const { counts, forms } = countWordCaseAndForms(doc);
  const wordCase: WordCaseEntry[] = [];
  for (const [key, count] of counts) {
    wordCase.push([key, count.upper, count.lower]);
  }
  const wordForms: WordFormEntry[] = [];
  for (const [key, { form, count, marked, lower }] of forms) {
    wordForms.push([key, form, count, marked, lower]);
  }
  return { wordCase: wordCase.sort(byKey), wordForms: wordForms.sort(byKey) };
}

/** An analysis plus what preparation knew about the page but the analysis does not keep. */
export interface AnalysisWithWarnings {
  readonly analysis: DocAnalysis;
  /** The page's ignore-comment warnings, in source order. Empty for a skipped page. */
  readonly ignoreWarnings: readonly IgnoreWarning[];
  readonly moreIgnoreWarnings: number;
  /** True when the text began with a byte order mark that parsing removed. */
  readonly hasBom: boolean;
  /**
   * The preparation this analysis came from, undefined when the page was
   * skipped. For the checker, so it can build page templates without
   * preparing twice. Never stored: it is not plain JSON data.
   */
  readonly doc: PreparedDoc | undefined;
}

/** Prepares one doc and keeps everything the indexer needs. Plain JSON data out. */
export function analyseDoc(
  text: string,
  syntax: MarkdownSyntax,
  options: AnalyseOptions,
): DocAnalysis {
  return analyseDocWithWarnings(text, syntax, options).analysis;
}

/** Like analyseDoc, from the same single preparation, but also returns the ignore warnings. */
export function analyseDocWithWarnings(
  text: string,
  syntax: MarkdownSyntax,
  options: AnalyseOptions,
): AnalysisWithWarnings {
  const doc = prepareDoc(
    text,
    syntax,
    options.productNames === undefined
      ? {}
      : { productNames: options.productNames },
  );
  if (doc.kind === "skipped") {
    return {
      analysis: {
        kind: "skipped",
        syntax: doc.syntax,
        reason: doc.reason,
        message: doc.message,
        line: doc.line,
        column: doc.column,
      },
      ignoreWarnings: [],
      moreIgnoreWarnings: 0,
      hasBom: false,
      doc: undefined,
    };
  }
  const extracted = runExtractors(options.registry, doc);
  const { problems } = extracted;
  // Ignore comments that name checks drop only those checks' observations.
  const observations = dropIgnoredObservations(
    extracted.observations,
    doc.checkIgnores,
  );
  const keysByRange = decidingKeysByRange(doc);
  const titleHeadings: TitleHeading[] = [];
  observations.forEach((observation, index) => {
    const level = /^heading\.case\.(h1|h2plus)$/.exec(observation.dimension);
    if (level?.[1] === undefined || observation.value !== "title") return;
    const keys = keysByRange.get(
      rangeKey(level[1], observation.range.start, observation.range.end),
    );
    if (keys !== undefined && canBeLearned(keys)) {
      titleHeadings.push({ observation: index, keys });
    }
  });
  const { wordCase, wordForms } = wordEntries(doc);
  const ignoreWarnings: IgnoreWarning[] = [];
  for (const warning of doc.warnings) {
    if (warning.from === "ignore") {
      ignoreWarnings.push({
        code: warning.code,
        line: warning.line,
        column: warning.column,
      });
    }
  }
  return {
    analysis: {
      kind: "analysed",
      syntax: doc.syntax,
      frontmatter: storeFrontmatter(doc.frontmatter),
      observations,
      titleHeadings,
      wordCase,
      wordForms,
      problems,
      templates: buildTemplates(doc, options.templateTerms),
    },
    ignoreWarnings,
    moreIgnoreWarnings: doc.moreWarnings,
    hasBom: doc.parsed.hasBom,
    doc,
  };
}
