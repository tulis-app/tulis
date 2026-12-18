import { readBlobEntry, writeBlobEntry } from "../cache/blob-entries.js";
import { createCacheKey } from "../cache/cache-key.js";
import { findCacheLocation } from "../cache/cache-location.js";
import { writeManifest } from "../cache/manifests.js";
import { openCache, type OpenCache } from "../cache/open-cache.js";
import type { PruneResult } from "../cache/prune.js";
import { readSavedIndex } from "../cache/saved-indexes.js";
import type { TulisConfig } from "../config/config-types.js";
import type { VariantGroup } from "../config/variants-types.js";
import { mergePluralFolderTypes } from "../doc-types/merge-plural-folder-types.js";
import {
  createDocTypeResolver,
  type DocType,
} from "../doc-types/resolve-doc-type.js";
import type { ExtractionProblemKind } from "../extract/run-extractors.js";
import {
  openBlobReader,
  type BlobReader,
  type BlobResult,
} from "../git/blob-reader.js";
import { isShallowRepository } from "../git/clone-kind.js";
import type { GitRunner } from "../git/git-runner.js";
import { resolveProdRef, type ProdRef } from "../git/prod-ref.js";
import {
  learnProperNounForms,
  learnProperNouns,
  sumWordCase,
  type WordCaseCount,
  type WordForm,
} from "../headings/proper-nouns.js";
import type { FrontmatterData } from "../markdown/frontmatter-data.js";
import type { MarkdownSyntax } from "../markdown/parse-markdown.js";
import type { PrepareSkipReason } from "../prepare/prepare-doc.js";
import { PREPARE_TIME_LIMIT_MS } from "../prepare/doc-preparer.js";
import { countTemplates } from "../templates/count-templates.js";
import type {
  TemplateCounts,
  TemplateDoc,
} from "../templates/template-types.js";
import {
  countDocs,
  settleCounts,
  summariseAnalysis,
  type AnalysedSummary,
  type CountedDoc,
  type IndexCounts,
} from "./aggregate.js";
import { createAnalyserPool } from "./analyser-pool.js";
import { parseDocAnalysis } from "./analysis-entry.js";
import type {
  DocAnalysis,
  SkippedAnalysis,
  StoredFrontmatter,
} from "./doc-analysis.js";
import { createDocAnalyser } from "./doc-analyser.js";
import { chooseListing } from "./choose-listing.js";
import { indexSettingsHash } from "./index-settings.js";
import type { DocFile, DocListingWarning } from "./list-docs.js";
import { parseSavedIndex } from "./saved-index.js";
import { readDocWeights } from "./recency.js";
import type { DocWeights, Recency } from "./recency-model.js";
import { saveIndexAndState, type FinishedIndex } from "./save-index.js";

export const MAX_INDEX_WARNINGS = 1000;

/** Most blobs read and analysed at once. */
const MAX_BLOBS_IN_FLIGHT = 64;
const MAX_WORKERS = 16;

export interface BuildIndexOptions {
  readonly runner: GitRunner;
  readonly config: TulisConfig;
  /** ResolvedGroups.groups: seeds merged with the team's variants. */
  readonly groups: readonly VariantGroup[];
  readonly productNames?: readonly string[];
  /**
   * Worker threads. Integer, 1 to 16. Default DEFAULT_WORKERS: one worker
   * meets both the 60 s first-index and the 500 MB memory targets on the
   * 2,000-doc corpus; each extra worker added about 200 MB for little gain.
   */
  readonly workers?: number;
  /** Milliseconds one doc may take. Default PREPARE_TIME_LIMIT_MS. */
  readonly timeLimitMs?: number;
  /**
   * "auto" (default) may answer from the saved index of the prod commit, or
   * list only what changed since the last indexed commit. "full" always lists
   * the whole tree and never takes the saved shortcut (per-blob entries are
   * still reused, as an entry never goes stale).
   */
  readonly refresh?: "auto" | "full";
  /** Milliseconds the date read may take. Integer, 1 or more. Default is the date reader's own. */
  readonly recencyTimeLimitMs?: number;
  readonly onProgress?: (progress: IndexProgress) => void;
}

export interface IndexProgress {
  readonly done: number;
  readonly total: number;
}

export type IndexedDocOutcome =
  "analysed" | "skipped" | "too-large" | "missing";

export interface IndexedDoc {
  readonly path: string;
  readonly blobId: string;
  readonly syntax: MarkdownSyntax;
  readonly outcome: IndexedDocOutcome;
  /** Only for analysed docs. */
  readonly docType: DocType | undefined;
  /** The doc's recency weight, in [MIN_RECENCY_WEIGHT, 1]; 1 when it has none. Every doc has one, whatever its outcome. */
  readonly weight: number;
}

export type IndexWarning =
  | DocListingWarning
  | { readonly kind: "too-large"; readonly path: string; readonly size: number }
  | { readonly kind: "missing-blob"; readonly path: string }
  | {
      readonly kind: "skipped-doc";
      readonly path: string;
      readonly reason: Exclude<PrepareSkipReason, "non-english">;
      readonly message: string | undefined;
      readonly line: number | undefined;
      readonly column: number | undefined;
    }
  | {
      readonly kind: "extractor-problem";
      readonly path: string;
      readonly extractorId: string;
      readonly problem: ExtractionProblemKind;
      readonly count: number;
    };

export interface IndexStats {
  /** Doc paths listed. */
  readonly docs: number;
  /** Unique blobs among them. */
  readonly blobs: number;
  /** Blobs whose analysis came entirely from the cache. */
  readonly fromCache: number;
  /** Blobs sent to an analyser in this run (a time-limit skip counts, though it is not stored). */
  readonly analysed: number;
  /** Doc paths by outcome other than analysed. */
  readonly skipped: number;
  readonly nonEnglish: number;
  readonly tooLarge: number;
  readonly missing: number;
  /**
   * Doc paths, other than too-large and missing ones, whose analysis was
   * already counted (in `analysed` or `fromCache`) for an earlier path with the
   * same content. So analysed + fromCache + tooLarge + missing + sameContent
   * equals docs.
   */
  readonly sameContent: number;
}

/** How the doc list was found: the saved index answered ("unchanged"), only the changes since the last indexed commit were listed ("incremental"), or the whole tree was ("full"). */
export type IndexFreshness = "unchanged" | "incremental" | "full";

export interface BuiltIndex {
  readonly prod: ProdRef;
  readonly cacheRebuilt: boolean;
  /** In path order. */
  readonly docs: readonly IndexedDoc[];
  /** How the docs were weighted by when they last changed. */
  readonly recency: Recency;
  readonly properNouns: ReadonlySet<string>;
  /** Key to how it is written: every learned proper noun that has a recorded form, and keys used in a marked form (GitLab, SSH) like a proper noun. */
  readonly properNounForms: ReadonlyMap<string, string>;
  readonly counts: IndexCounts;
  /** Templates used in at least two docs, counted per doc path like the observations. */
  readonly templates: TemplateCounts;
  readonly stats: IndexStats;
  readonly warnings: readonly IndexWarning[];
  readonly moreWarnings: number;
  readonly freshness: IndexFreshness;
  /** What pruning deleted in this run; undefined when pruning did not run. */
  readonly pruned: PruneResult | undefined;
}

/** What is kept of one blob after it is read, analysed or loaded from the cache. */
type BlobSummary =
  | ({ readonly kind: "analysed" } & AnalysedSummary)
  | { readonly kind: "skipped"; readonly analysis: SkippedAnalysis }
  | { readonly kind: "too-large"; readonly size: number }
  | { readonly kind: "missing" };

/** Keeps the first `max` warnings and counts the rest. */
export function createWarningList(max: number): {
  add(warning: IndexWarning): void;
  readonly warnings: IndexWarning[];
  readonly more: () => number;
} {
  const warnings: IndexWarning[] = [];
  let more = 0;
  return {
    add(warning) {
      if (warnings.length < max) warnings.push(warning);
      else more += 1;
    },
    warnings,
    more: () => more,
  };
}

export const DEFAULT_WORKERS = 1;

function checkWorkers(workers: number | undefined): number {
  if (workers === undefined) return DEFAULT_WORKERS;
  if (!Number.isInteger(workers) || workers < 1 || workers > MAX_WORKERS) {
    throw new Error(
      `The workers option must be a whole number from 1 to ${String(MAX_WORKERS)}.`,
    );
  }
  return workers;
}

function checkRefresh(refresh: string | undefined): "auto" | "full" {
  if (refresh === undefined) return "auto";
  if (refresh !== "auto" && refresh !== "full") {
    throw new Error('The refresh option must be "auto" or "full".');
  }
  return refresh;
}

function checkRecencyTimeLimit(limit: number | undefined): void {
  if (limit === undefined) return;
  if (!Number.isInteger(limit) || limit < 1) {
    throw new Error(
      "The recencyTimeLimitMs option must be a whole number of 1 or more.",
    );
  }
}

/** True for a shallow clone, false for a full one, undefined when git could not say. */
async function readShallow(runner: GitRunner): Promise<boolean | undefined> {
  try {
    return await isShallowRepository(runner);
  } catch {
    return undefined;
  }
}

/**
 * A saved index may be reused only when it was weighted the way this clone
 * needs: made in a shallow clone, it needs a clone that is still shallow; made
 * in a full clone, it needs one that is not. When git could not say, nothing
 * is reused.
 */
function recencyAgrees(saved: Recency, shallow: boolean | undefined): boolean {
  if (shallow === undefined) return false;
  const madeShallow =
    saved.kind === "equal" && saved.reason === "shallow-clone";
  return madeShallow === shallow;
}

/** Starts the date read. Never rejects for a git problem. */
function startWeights(
  runner: GitRunner,
  options: {
    readonly prodCommit: string;
    readonly paths: ReadonlySet<string>;
    readonly halfLifeDays: number;
    readonly shallow: boolean | undefined;
    readonly timeLimitMs: number | undefined;
  },
): Promise<DocWeights> {
  const { shallow, timeLimitMs, ...rest } = options;
  if (shallow === undefined) {
    return Promise.resolve({
      recency: { kind: "equal", reason: "unavailable" },
      weights: new Map(),
    });
  }
  return readDocWeights(runner, {
    ...rest,
    shallow,
    ...(timeLimitMs === undefined ? {} : { timeLimitMs }),
  });
}

function summarise(analysis: DocAnalysis): BlobSummary {
  if (analysis.kind === "skipped") return { kind: "skipped", analysis };
  return { kind: "analysed", ...summariseAnalysis(analysis) };
}

/** Runs `task` on every item with at most `limit` running; the next starts as soon as one ends. Stops starting new tasks after a failure, then rethrows the first. */
export async function runLimited<T>(
  items: readonly T[],
  limit: number,
  task: (item: T) => Promise<void>,
): Promise<void> {
  let next = 0;
  let failure: { readonly error: unknown } | undefined;
  async function lane(): Promise<void> {
    while (failure === undefined && next < items.length) {
      const item = items[next];
      next += 1;
      if (item === undefined) continue;
      try {
        await task(item);
      } catch (error) {
        failure ??= { error };
      }
    }
  }
  const lanes: Promise<void>[] = [];
  for (let i = 0; i < Math.min(limit, items.length); i += 1) {
    lanes.push(lane());
  }
  await Promise.all(lanes);
  if (failure !== undefined) throw failure.error;
}

/** Turns stored frontmatter back into the parsed form the doc type resolver reads. */
export function frontmatterData(
  stored: StoredFrontmatter | undefined,
): FrontmatterData | undefined {
  if (stored === undefined) return undefined;
  const data: FrontmatterData = {
    format: stored.format,
    fields: new Map(stored.fields),
    warnings: [],
  };
  return data;
}

interface BlobWork {
  readonly blobId: string;
  readonly docs: readonly DocFile[];
}

/** One summary per blob and syntax. */
function summaryKey(blobId: string, syntax: MarkdownSyntax): string {
  return `${blobId}|${syntax}`;
}

/** The first doc of each syntax, in first-seen order. */
function firstDocBySyntax(
  docs: readonly DocFile[],
): Map<MarkdownSyntax, DocFile> {
  const first = new Map<MarkdownSyntax, DocFile>();
  for (const doc of docs) {
    if (!first.has(doc.syntax)) first.set(doc.syntax, doc);
  }
  return first;
}

/** Groups the listed docs by blob, in first-seen order. */
function uniqueBlobs(docs: readonly DocFile[]): BlobWork[] {
  const byBlob = new Map<string, DocFile[]>();
  for (const doc of docs) {
    const list = byBlob.get(doc.blobId);
    if (list === undefined) byBlob.set(doc.blobId, [doc]);
    else list.push(doc);
  }
  return [...byBlob].map(([blobId, list]) => ({ blobId, docs: list }));
}

/**
 * Indexes the docs at the prod commit. When the saved index of this commit
 * matches the settings it is returned as is. Otherwise the doc list is built
 * from the last indexed commit plus a tree diff, or from the whole tree. Then
 * it reuses cached analyses, analyses new blobs on worker threads, saves
 * entries, the manifest and the index, learns proper nouns, settles heading
 * case, decides doc types, adds up the counts and prunes the cache when due.
 * Rejects with NoProdRefError, GitCommandError, CacheError or GlobError;
 * never for a single doc's problem. Throws Error for bad options.
 */
export async function buildIndex(
  options: BuildIndexOptions,
): Promise<BuiltIndex> {
  const { runner, config, groups } = options;
  const workerCount = checkWorkers(options.workers);
  const refresh = checkRefresh(options.refresh);
  checkRecencyTimeLimit(options.recencyTimeLimitMs);
  const prod = await resolveProdRef(runner, config.prodBranch);
  const shallow = await readShallow(runner);
  const cache: OpenCache = await openCache(
    await findCacheLocation(runner),
    createCacheKey(groups),
  );
  const settingsHash = indexSettingsHash(config, options.productNames);

  if (refresh !== "full") {
    const saved = await readSavedIndex(cache, prod.commit, parseSavedIndex);
    if (
      saved.kind === "found" &&
      saved.value.settingsHash === settingsHash &&
      recencyAgrees(saved.value.recency, shallow)
    ) {
      const { value } = saved;
      options.onProgress?.({
        done: value.docs.length,
        total: value.docs.length,
      });
      return {
        prod,
        cacheRebuilt: cache.rebuilt,
        docs: value.docs,
        recency: value.recency,
        properNouns: new Set(value.properNouns),
        properNounForms: value.properNounForms,
        counts: value.counts,
        templates: value.templates,
        stats: {
          ...value.stats,
          fromCache: value.stats.fromCache + value.stats.analysed,
          analysed: 0,
        },
        warnings: value.warnings,
        moreWarnings: value.moreWarnings,
        freshness: "unchanged",
        pruned: undefined,
      };
    }
  }

  const { listing, freshness } = await chooseListing({
    runner,
    cache,
    config,
    commit: prod.commit,
    settingsHash,
    refresh,
  });
  const resolver = createDocTypeResolver(config);

  const blobs = uniqueBlobs(listing.docs);
  const summaries = new Map<string, BlobSummary>();
  let fromCache = 0;
  let analysedBlobs = 0;
  // An object, so the checker sees the change made inside processBlob.
  const timeLimit = { hit: false };
  let done = 0;
  const total = listing.docs.length;
  options.onProgress?.({ done, total });

  const pool = createAnalyserPool(workerCount, () =>
    createDocAnalyser({
      groups,
      timeLimitMs: options.timeLimitMs ?? PREPARE_TIME_LIMIT_MS,
      ...(options.productNames === undefined
        ? {}
        : { productNames: options.productNames }),
    }),
  );
  // The dates are read while the blobs are analysed, and awaited before counting.
  // Started last, with nothing that can throw before the try block, because buildIndex
  // must never settle while this read's git process is still running.
  const pendingWeights = startWeights(runner, {
    prodCommit: prod.commit,
    paths: new Set(listing.docs.map((doc) => doc.path)),
    halfLifeDays: config.tuning.recencyHalfLifeDays,
    shallow,
    timeLimitMs: options.recencyTimeLimitMs,
  });
  // If the analysis fails first, nobody awaits this: keep it from going unhandled.
  pendingWeights.catch(() => undefined);

  let reader: BlobReader | undefined;
  try {
    reader = openBlobReader(runner, { maxBlobBytes: config.maxFileSize });
    const blobReader = reader;

    const processBlob = async (work: BlobWork): Promise<void> => {
      const cached = await readBlobEntry(cache, work.blobId, parseDocAnalysis);
      // The entry keeps the syntax of the first path that stored it. A path
      // with another syntax is analysed for its own syntax and not stored,
      // so two runs never overwrite each other's entry.
      let mayStore = cached.kind !== "found";
      let blob: BlobResult | undefined;
      let analysedHere = false;
      let usedEntry = false;
      for (const [syntax, firstDoc] of firstDocBySyntax(work.docs)) {
        const key = summaryKey(work.blobId, syntax);
        if (cached.kind === "found" && cached.value.syntax === syntax) {
          summaries.set(key, summarise(cached.value));
          usedEntry = true;
          continue;
        }
        blob ??= await blobReader.read(work.blobId);
        if (blob.kind === "too-large") {
          summaries.set(key, { kind: "too-large", size: blob.size });
        } else if (blob.kind === "missing") {
          summaries.set(key, { kind: "missing" });
        } else {
          const analysis = await pool.analyse(
            blob.content.toString("utf8"),
            firstDoc.syntax,
          );
          analysedHere = true;
          // A time limit can be a busy machine, so the next run tries again.
          const timedOut =
            analysis.kind === "skipped" && analysis.reason === "time-limit";
          if (timedOut) timeLimit.hit = true;
          if (mayStore && !timedOut) {
            await writeBlobEntry(cache, work.blobId, analysis);
            mayStore = false;
          }
          summaries.set(key, summarise(analysis));
        }
      }
      if (analysedHere) analysedBlobs += 1;
      else if (usedEntry) fromCache += 1;
      done += work.docs.length;
      options.onProgress?.({ done, total });
    };

    await runLimited(blobs, MAX_BLOBS_IN_FLIGHT, processBlob);
  } catch (error) {
    // The real error wins over any failure to close. The date read is waited for too.
    await Promise.allSettled([pool.close(), reader?.close(), pendingWeights]);
    throw error;
  }
  // After success, a failure to close is reported.
  const closing = await Promise.allSettled([
    pool.close(),
    reader.close(),
    pendingWeights,
  ]);
  for (const result of closing.slice(0, 2)) {
    if (result.status === "rejected") throw result.reason as unknown;
  }

  // Proper nouns come from every analysed doc path (a shared blob counts per path).
  function* wordCases(): Generator<ReadonlyMap<string, WordCaseCount>> {
    for (const doc of listing.docs) {
      const summary = summaries.get(summaryKey(doc.blobId, doc.syntax));
      if (summary?.kind === "analysed") yield summary.wordCase;
    }
  }
  const wordTotals = sumWordCase(wordCases());
  const properNouns = learnProperNouns(wordTotals);
  function* wordForms(): Generator<ReadonlyMap<string, WordForm>> {
    for (const doc of listing.docs) {
      const summary = summaries.get(summaryKey(doc.blobId, doc.syntax));
      if (summary?.kind === "analysed") yield summary.wordForms;
    }
  }
  const properNounForms = learnProperNounForms(
    wordForms(),
    properNouns,
    wordTotals,
  );

  const docWeights = await pendingWeights;

  const warnings = createWarningList(MAX_INDEX_WARNINGS);
  for (const warning of listing.warnings) warnings.add(warning);

  const indexed: IndexedDoc[] = [];
  let skipped = 0;
  let nonEnglish = 0;
  let tooLarge = 0;
  let missing = 0;
  let sameContent = 0;
  // Blobs whose analysis already counted once, in analysed or fromCache.
  const countedBlobs = new Set<string>();
  // Doc types are decided per doc, then plural folder types are merged repo-wide.
  const resolvedTypes: DocType[] = [];
  for (const doc of listing.docs) {
    const summary = summaries.get(summaryKey(doc.blobId, doc.syntax));
    if (summary?.kind === "analysed") {
      resolvedTypes.push(
        resolver.resolve(doc.path, frontmatterData(summary.frontmatter)),
      );
    }
  }
  const mergedTypes = mergePluralFolderTypes(resolvedTypes);
  let nextType = 0;
  const templateDocs: TemplateDoc[] = [];
  function* countedDocs(): Generator<CountedDoc> {
    for (const doc of listing.docs) {
      const summary = summaries.get(summaryKey(doc.blobId, doc.syntax));
      const weight = docWeights.weights.get(doc.path) ?? 1;
      const base = {
        path: doc.path,
        blobId: doc.blobId,
        syntax: doc.syntax,
        weight,
      };
      if (summary === undefined) {
        throw new Error("A listed blob has no result.");
      }
      if (summary.kind === "analysed") {
        const docType = mergedTypes[nextType];
        nextType += 1;
        if (docType === undefined) throw new Error("A doc has no type.");
        if (countedBlobs.has(doc.blobId)) sameContent += 1;
        else countedBlobs.add(doc.blobId);
        indexed.push({ ...base, outcome: "analysed", docType });
        templateDocs.push({ docType, templates: summary.templates });
        yield {
          docType,
          counts: settleCounts(summary, properNouns),
          weight,
        };
        for (const problem of summary.problems) {
          warnings.add({
            kind: "extractor-problem",
            path: doc.path,
            extractorId: problem.extractorId,
            problem: problem.kind,
            count: problem.count,
          });
        }
      } else if (summary.kind === "skipped") {
        indexed.push({ ...base, outcome: "skipped", docType: undefined });
        skipped += 1;
        if (countedBlobs.has(doc.blobId)) sameContent += 1;
        else countedBlobs.add(doc.blobId);
        const analysis = summary.analysis;
        if (analysis.reason === "non-english") {
          nonEnglish += 1;
        } else {
          warnings.add({
            kind: "skipped-doc",
            path: doc.path,
            reason: analysis.reason,
            message: analysis.message,
            line: analysis.line,
            column: analysis.column,
          });
        }
      } else if (summary.kind === "too-large") {
        indexed.push({ ...base, outcome: "too-large", docType: undefined });
        tooLarge += 1;
        warnings.add({ kind: "too-large", path: doc.path, size: summary.size });
      } else {
        indexed.push({ ...base, outcome: "missing", docType: undefined });
        missing += 1;
        warnings.add({ kind: "missing-blob", path: doc.path });
      }
    }
  }
  const counts = countDocs(countedDocs());
  const templates = countTemplates(templateDocs, properNounForms);

  const files = new Map<string, string>();
  for (const doc of listing.docs) files.set(doc.path, doc.blobId);
  await writeManifest(cache, { commit: prod.commit, files });

  const stats: IndexStats = {
    docs: listing.docs.length,
    blobs: blobs.length,
    fromCache,
    analysed: analysedBlobs,
    skipped,
    nonEnglish,
    tooLarge,
    missing,
    sameContent,
  };
  // After a time-limit skip nothing is saved, so the next run retries it. The
  // same goes for dates git could not read: a saved index with equal weights
  // would be reused later as if the clone were complete.
  const datesUnreadable =
    docWeights.recency.kind === "equal" &&
    docWeights.recency.reason === "unavailable";
  const finished: FinishedIndex | undefined =
    timeLimit.hit || datesUnreadable
      ? undefined
      : {
          settingsHash,
          recency: docWeights.recency,
          docs: indexed,
          properNouns: [...properNouns].sort(),
          properNounForms,
          counts,
          templates,
          stats,
          warnings: warnings.warnings,
          moreWarnings: warnings.more(),
          listingWarnings: listing.warnings,
        };
  const pruned = await saveIndexAndState(cache, prod.commit, finished);

  return {
    prod,
    cacheRebuilt: cache.rebuilt,
    docs: indexed,
    recency: docWeights.recency,
    properNouns,
    properNounForms,
    counts,
    templates,
    stats,
    warnings: warnings.warnings,
    moreWarnings: warnings.more(),
    freshness,
    pruned,
  };
}
