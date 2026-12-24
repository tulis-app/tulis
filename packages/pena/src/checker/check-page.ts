import type { TulisConfig } from "../config/config-types.js";
import type { VariantGroup } from "../config/variants-types.js";
import type { GroupSwaps } from "../history/history-model.js";
import { mergePluralFolderTypes } from "../doc-types/merge-plural-folder-types.js";
import {
  createDocTypeResolver,
  type DocType,
} from "../doc-types/resolve-doc-type.js";
import { createBuiltInExtractors } from "../extract/built-in-extractors.js";
import { createExtractorRegistry } from "../extract/registry.js";
import { analyseDocWithWarnings } from "../indexer/analyse-doc.js";
import { warmUpTagger } from "../language/warm-up-tagger.js";
import { frontmatterData, type BuiltIndex } from "../indexer/build-index.js";
import type {
  SkippedAnalysis,
  StoredFrontmatter,
} from "../indexer/doc-analysis.js";
import { settleHeadingCase } from "../indexer/settle-heading-case.js";
import type { IgnoreWarning } from "../markdown/ignored-ranges.js";
import type { MarkdownSyntax } from "../markdown/parse-markdown.js";
import type { ProductNameMatcher } from "../markdown/product-names.js";
import { checkRelativePath } from "../paths/safe-path.js";
import { PREPARE_TIME_LIMIT_MS } from "../prepare/doc-preparer.js";
import { runWithTimeLimit } from "../prepare/time-limit.js";
import { createTemplateTerms } from "../templates/build-templates.js";
import { checkObservations } from "./check-observations.js";
import type { CheckOutcome, TemplateRewrite } from "./check-model.js";
import {
  limitRewritesToChangedLines,
  limitToChangedLines,
} from "./check-scope.js";
import { addTermSuggestions, findPageRewrites } from "./page-rewrites.js";
import type { ChangedLines, ProdCopy } from "./scope-model.js";
import { subtractDoc } from "./subtract-doc.js";
import {
  DEFAULT_LEVEL_CUTOFFS,
  type Confidence,
  type DismissalTotals,
  type LevelCutoffs,
} from "./confidence-model.js";
import type { ConfidenceContext } from "./confidence.js";

export interface CheckPageOptions {
  readonly index: BuiltIndex;
  /** threshold, minDocs, maxFileSize, include and docTypes are read. */
  readonly config: TulisConfig;
  /** The same resolved groups buildIndex was given. */
  readonly groups: readonly VariantGroup[];
  readonly productNames?: ProductNameMatcher;
  /** Repo-relative with forward slashes, as in index.docs. */
  readonly path: string;
  readonly text: string;
  readonly syntax: MarkdownSyntax;
  /** The page's prod copy (from loadProdCopy); its counts are subtracted first. */
  readonly prodCopy?: ProdCopy;
  /** From findChangedLines; absent checks the whole page. */
  readonly changedLines?: ChangedLines;
  /** Stored history evidence for `groups`; absent when there is none to use. */
  readonly groupSwaps?: readonly GroupSwaps[];
  /** Where flags turn strong, hint or hidden; hidden ones are dropped. Defaults to DEFAULT_LEVEL_CUTOFFS. */
  readonly levelCutoffs?: LevelCutoffs;
  /** The team's dismissals per check ID; absent means none. */
  readonly dismissals?: DismissalTotals;
  /** Milliseconds the check may take. Default PREPARE_TIME_LIMIT_MS. */
  readonly timeLimitMs?: number;
}

export type PageCheck =
  | {
      readonly kind: "checked";
      readonly docType: DocType;
      readonly outcome: CheckOutcome;
      /** Rewrite suggestions in page order, limited to the changed lines like the flags. */
      readonly rewrites: readonly TemplateRewrite[];
      /** Page order, as the scan produced them; columns point into the text as given. */
      readonly ignoreWarnings: readonly IgnoreWarning[];
      /** Warnings the scan dropped after keeping the first MAX_IGNORE_WARNINGS. */
      readonly moreIgnoreWarnings: number;
    }
  | { readonly kind: "skipped"; readonly analysis: SkippedAnalysis }
  | { readonly kind: "too-large"; readonly size: number };

/** A byte order mark is one UTF-16 code unit. */
const BOM_LENGTH = 1;

/** Hidden flags and rewrites are never reported. */
function isShown(item: { readonly confidence: Confidence }): boolean {
  return item.confidence.level !== "hidden";
}

/** The page's type, merged with the index's folder types like the indexer does. */
function resolvePageDocType(
  options: CheckPageOptions,
  frontmatter: StoredFrontmatter | undefined,
): DocType {
  const resolver = createDocTypeResolver(options.config);
  const indexTypes: DocType[] = [];
  for (const doc of options.index.docs) {
    if (doc.docType !== undefined) indexTypes.push(doc.docType);
  }
  const pageType = resolver.resolve(options.path, frontmatterData(frontmatter));
  const merged = mergePluralFolderTypes([...indexTypes, pageType]);
  return merged[merged.length - 1] ?? pageType;
}

/** The result for a page that takes too long to read. */
function tooSlow(syntax: MarkdownSyntax): PageCheck {
  return {
    kind: "skipped",
    analysis: {
      kind: "skipped",
      syntax,
      reason: "time-limit",
      message: undefined,
      line: undefined,
      column: undefined,
    },
  };
}

/**
 * The check of a page that is not too large. It runs under the time limit, so
 * it must not change anything that outlives it.
 */
function checkText(options: CheckPageOptions): PageCheck {
  const registry = createExtractorRegistry(
    createBuiltInExtractors({ groups: options.groups }),
  );
  const terms = createTemplateTerms(options.groups);
  const prepared = analyseDocWithWarnings(options.text, options.syntax, {
    registry,
    templateTerms: terms,
    ...(options.productNames === undefined
      ? {}
      : { productNames: options.productNames }),
  });
  const { analysis, doc } = prepared;
  if (analysis.kind === "skipped") return { kind: "skipped", analysis };
  // The preparation is kept for every analysed page; this only narrows its type.
  if (doc === undefined)
    throw new Error("An analysed page has no preparation.");

  const confidence: ConfidenceContext = {
    weights: options.config.tuning.confidenceWeights,
    threshold: options.config.threshold,
    minDocs: options.config.minDocs,
    recency: options.index.recency,
    groups: options.groups,
    cutoffs: options.levelCutoffs ?? DEFAULT_LEVEL_CUTOFFS,
    ...(options.groupSwaps === undefined
      ? {}
      : { groupSwaps: options.groupSwaps }),
    ...(options.dismissals === undefined
      ? {}
      : { dismissals: options.dismissals }),
  };
  const docType = resolvePageDocType(options, analysis.frontmatter);
  const observations = settleHeadingCase(analysis, options.index.properNouns);
  const checked = checkObservations(
    observations,
    options.prodCopy === undefined
      ? options.index.counts
      : subtractDoc(options.index.counts, options.prodCopy),
    docType.from === "none" ? undefined : docType.type,
    {
      threshold: options.config.threshold,
      minDocs: options.config.minDocs,
      confidence,
    },
  );
  const withSuggestions = addTermSuggestions(checked.flags, doc.parsed.source);
  const checkedOutcome: CheckOutcome = {
    ...checked,
    flags: withSuggestions.filter(isShown),
  };
  const rewrites = findPageRewrites({
    doc,
    terms,
    index: options.index,
    config: options.config,
    ownTemplates: options.prodCopy?.templates ?? [],
    flags: checkedOutcome.flags,
    confidence,
  }).filter(isShown);
  const outcome =
    options.changedLines === undefined
      ? checkedOutcome
      : limitToChangedLines(checkedOutcome, options.text, options.changedLines);
  return {
    kind: "checked",
    docType,
    outcome,
    rewrites:
      options.changedLines === undefined
        ? rewrites
        : limitRewritesToChangedLines(
            rewrites,
            options.text,
            options.changedLines,
          ),
    ignoreWarnings: prepared.ignoreWarnings.map((warning) =>
      prepared.hasBom && warning.line === 1
        ? { ...warning, column: warning.column + BOM_LENGTH }
        : warning,
    ),
    moreIgnoreWarnings: prepared.moreIgnoreWarnings,
  };
}

/**
 * Checks one page's text against a built index. The text is what is checked,
 * never the prod copy of the path. Does no file system, git or network access.
 *
 * @throws SafePathError("bad-name") when the path is not a clean repo-relative
 * path: empty, an empty segment, `.`, `..`, a backslash or a control character.
 */
export function checkPage(options: CheckPageOptions): PageCheck {
  checkRelativePath(options.path.split("/"));
  const size = Buffer.byteLength(options.text, "utf8");
  if (size > options.config.maxFileSize) return { kind: "too-large", size };

  // The tagger's first use must not be stopped, so it comes before the limit.
  warmUpTagger();
  // A crafted page, or a crowd of saved sentences in a hostile repo, can make
  // the check take hours, and this thread has no other limit.
  const checked = runWithTimeLimit(
    () => checkText(options),
    options.timeLimitMs ?? PREPARE_TIME_LIMIT_MS,
  );
  return checked.kind === "done" ? checked.value : tooSlow(options.syntax);
}
