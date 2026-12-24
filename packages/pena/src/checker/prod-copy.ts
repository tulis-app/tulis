import { readBlobEntry } from "../cache/blob-entries.js";
import type { OpenCache } from "../cache/open-cache.js";
import type { TulisConfig } from "../config/config-types.js";
import type { VariantGroup } from "../config/variants-types.js";
import { createBuiltInExtractors } from "../extract/built-in-extractors.js";
import { createExtractorRegistry } from "../extract/registry.js";
import { openBlobReader, type BlobReader } from "../git/blob-reader.js";
import type { GitRunner } from "../git/git-runner.js";
import {
  settleCounts,
  summariseAnalysis,
  type ObservationCounts,
} from "../indexer/aggregate.js";
import { analyseDoc } from "../indexer/analyse-doc.js";
import { warmUpTagger } from "../language/warm-up-tagger.js";
import { parseDocAnalysis } from "../indexer/analysis-entry.js";
import type { BuiltIndex, IndexedDoc } from "../indexer/build-index.js";
import type { AnalysedDoc } from "../indexer/doc-analysis.js";
import type { ProductNameMatcher } from "../markdown/product-names.js";
import { checkRelativePath } from "../paths/safe-path.js";
import { PREPARE_TIME_LIMIT_MS } from "../prepare/doc-preparer.js";
import { runWithTimeLimit } from "../prepare/time-limit.js";
import { settleTemplate } from "../templates/count-templates.js";
import { createTemplateTerms } from "../templates/build-templates.js";
import type { ProdCopyResult } from "./scope-model.js";

export interface LoadProdCopyOptions {
  readonly index: BuiltIndex;
  readonly cache: OpenCache;
  readonly runner: GitRunner;
  /** maxFileSize is read. */
  readonly config: TulisConfig;
  /** The same resolved groups buildIndex was given. */
  readonly groups: readonly VariantGroup[];
  readonly productNames?: ProductNameMatcher;
  /** Repo-relative with forward slashes, as in index.docs. */
  readonly path: string;
  /** Milliseconds reading the copy may take. Default PREPARE_TIME_LIMIT_MS. */
  readonly timeLimitMs?: number;
}

function settled(
  analysis: AnalysedDoc,
  options: LoadProdCopyOptions,
): ObservationCounts {
  return settleCounts(summariseAnalysis(analysis), options.index.properNouns);
}

/**
 * Closes the reader without ever throwing, so that a failure to close cannot
 * replace the result or the error of the read (as in `buildIndex`).
 */
async function closeQuietly(reader: BlobReader): Promise<void> {
  try {
    await reader.close();
  } catch {
    // The read is over and the reader is only for reading: nothing to undo.
  }
}

/**
 * Finds the page's prod copy in the index and loads its settled counts: from
 * the blob's cache entry when it is usable, otherwise by analysing the blob
 * again, under the same time limit as the page check. Writes nothing to the
 * cache.
 *
 * @throws SafePathError("bad-name") when the path is not a clean repo-relative
 * path, before any cache or git access. GitCommandError and CacheError pass
 * through.
 */
export async function loadProdCopy(
  options: LoadProdCopyOptions,
): Promise<ProdCopyResult> {
  checkRelativePath(options.path.split("/"));
  const doc: IndexedDoc | undefined = options.index.docs.find(
    (candidate) => candidate.path === options.path,
  );
  if (doc === undefined) return { kind: "none", reason: "new-path" };
  if (doc.outcome !== "analysed") {
    return { kind: "none", reason: "not-counted" };
  }
  const found = (analysis: AnalysedDoc): ProdCopyResult => ({
    kind: "found",
    copy: {
      docType: doc.docType ?? { from: "none" },
      counts: settled(analysis, options),
      weight: doc.weight,
      templates: analysis.templates.map((template) =>
        settleTemplate(template, options.index.properNounForms),
      ),
    },
  });

  const entry = await readBlobEntry(
    options.cache,
    doc.blobId,
    parseDocAnalysis,
  );
  if (
    entry.kind === "found" &&
    entry.value.kind === "analysed" &&
    entry.value.syntax === doc.syntax
  ) {
    return found(entry.value);
  }

  const reader = openBlobReader(options.runner, {
    maxBlobBytes: options.config.maxFileSize,
  });
  try {
    const blob = await reader.read(doc.blobId);
    if (blob.kind === "missing") {
      return { kind: "unavailable", problem: "missing-object" };
    }
    if (blob.kind === "too-large") {
      return { kind: "unavailable", problem: "too-large" };
    }
    const registry = createExtractorRegistry(
      createBuiltInExtractors({ groups: options.groups }),
    );
    const templateTerms = createTemplateTerms(options.groups);
    // The tagger's first use must not be stopped, so it comes before the limit.
    warmUpTagger();
    const analysed = runWithTimeLimit(
      () =>
        analyseDoc(blob.content.toString("utf8"), doc.syntax, {
          registry,
          templateTerms,
          ...(options.productNames === undefined
            ? {}
            : { productNames: options.productNames }),
        }),
      options.timeLimitMs ?? PREPARE_TIME_LIMIT_MS,
    );
    if (analysed.kind === "time-limit" || analysed.value.kind === "skipped") {
      return { kind: "unavailable", problem: "skipped" };
    }
    return found(analysed.value);
  } finally {
    await closeQuietly(reader);
  }
}
