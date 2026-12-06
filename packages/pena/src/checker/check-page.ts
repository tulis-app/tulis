import type { TulisConfig } from "../config/config-types.js";
import type { VariantGroup } from "../config/variants-types.js";
import { mergePluralFolderTypes } from "../doc-types/merge-plural-folder-types.js";
import {
  createDocTypeResolver,
  type DocType,
} from "../doc-types/resolve-doc-type.js";
import { createBuiltInExtractors } from "../extract/built-in-extractors.js";
import { createExtractorRegistry } from "../extract/registry.js";
import { analyseDocWithWarnings } from "../indexer/analyse-doc.js";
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
import { createTemplateTerms } from "../templates/build-templates.js";
import { checkObservations } from "./check-observations.js";
import type { CheckOutcome } from "./check-model.js";
import { limitToChangedLines } from "./check-scope.js";
import type { ChangedLines, ProdCopy } from "./scope-model.js";
import { subtractDoc } from "./subtract-doc.js";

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
}

export type PageCheck =
  | {
      readonly kind: "checked";
      readonly docType: DocType;
      readonly outcome: CheckOutcome;
      /** Page order, as the scan produced them; columns point into the text as given. */
      readonly ignoreWarnings: readonly IgnoreWarning[];
      /** Warnings the scan dropped after keeping the first MAX_IGNORE_WARNINGS. */
      readonly moreIgnoreWarnings: number;
    }
  | { readonly kind: "skipped"; readonly analysis: SkippedAnalysis }
  | { readonly kind: "too-large"; readonly size: number };

/** A byte order mark is one UTF-16 code unit. */
const BOM_LENGTH = 1;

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

  const registry = createExtractorRegistry(
    createBuiltInExtractors({ groups: options.groups }),
  );
  const prepared = analyseDocWithWarnings(options.text, options.syntax, {
    registry,
    templateTerms: createTemplateTerms(options.groups),
    ...(options.productNames === undefined
      ? {}
      : { productNames: options.productNames }),
  });
  const { analysis } = prepared;
  if (analysis.kind === "skipped") return { kind: "skipped", analysis };

  const docType = resolvePageDocType(options, analysis.frontmatter);
  const observations = settleHeadingCase(analysis, options.index.properNouns);
  const checkedOutcome = checkObservations(
    observations,
    options.prodCopy === undefined
      ? options.index.counts
      : subtractDoc(options.index.counts, options.prodCopy),
    docType.from === "none" ? undefined : docType.type,
    { threshold: options.config.threshold, minDocs: options.config.minDocs },
  );
  const outcome =
    options.changedLines === undefined
      ? checkedOutcome
      : limitToChangedLines(checkedOutcome, options.text, options.changedLines);
  return {
    kind: "checked",
    docType,
    outcome,
    ignoreWarnings: prepared.ignoreWarnings.map((warning) =>
      prepared.hasBom && warning.line === 1
        ? { ...warning, column: warning.column + BOM_LENGTH }
        : warning,
    ),
    moreIgnoreWarnings: prepared.moreIgnoreWarnings,
  };
}
