/** The fields `tulis index --format json` prints. */
import type {
  BuiltIndex,
  HistoryPassResult,
  IndexedDoc,
  IndexWarning,
  PendingGroups,
} from "@tulis/pena";
import { swapEvidenceFields } from "./swap-json.js";

/** How the history read ended. A failure's message is the one the text shows. */
export type HistoryOutcome =
  HistoryPassResult | { readonly kind: "failed"; readonly message: string };

/** How saving the suggested word pairs ended. */
export type PendingOutcome =
  | { readonly kind: "saved"; readonly pending: PendingGroups }
  | { readonly kind: "failed"; readonly message: string };

export interface IndexJsonInput {
  readonly index: BuiltIndex;
  /** The prod commit's date, in ISO 8601. */
  readonly commitDate: string;
  readonly history: HistoryOutcome;
  readonly pending: PendingOutcome;
}

/** The warnings that say why one doc or path was left out. */
type SkipWarning = Exclude<IndexWarning, { kind: "extractor-problem" }>;

function skippedEntry(
  file: string,
  reason: string,
  details: {
    readonly message?: string | undefined;
    readonly line?: number | undefined;
    readonly column?: number | undefined;
    readonly size?: number | undefined;
  } = {},
) {
  return {
    file,
    reason,
    message: details.message ?? null,
    line: details.line ?? null,
    column: details.column ?? null,
    size: details.size ?? null,
  };
}

function fromWarning(warning: SkipWarning) {
  const { path } = warning;
  switch (warning.kind) {
    case "skipped-entry":
      return skippedEntry(path, warning.reason);
    case "skipped-doc":
      return skippedEntry(path, warning.reason, warning);
    case "too-large":
      return skippedEntry(path, warning.kind, warning);
    case "undecodable-name":
    case "missing-blob":
      return skippedEntry(path, warning.kind);
  }
}

/** A left-out doc with no warning of its own. */
function withoutWarning(doc: IndexedDoc, moreWarnings: number) {
  if (doc.outcome === "too-large") return skippedEntry(doc.path, "too-large");
  if (doc.outcome === "missing") return skippedEntry(doc.path, "missing-blob");
  // Docs that are not English get no warning. Once warnings have been left
  // out, a missing one no longer says that.
  return skippedEntry(doc.path, moreWarnings === 0 ? "non-english" : "unknown");
}

/** Every doc and path that was left out, in path order. */
function skippedDocs(index: BuiltIndex) {
  const warnings = new Map<string, SkipWarning>();
  for (const warning of index.warnings) {
    if (warning.kind !== "extractor-problem") {
      warnings.set(warning.path, warning);
    }
  }
  const entries = [];
  for (const doc of index.docs) {
    if (doc.outcome === "analysed") continue;
    const warning = warnings.get(doc.path);
    warnings.delete(doc.path);
    entries.push(
      warning === undefined
        ? withoutWarning(doc, index.moreWarnings)
        : fromWarning(warning),
    );
  }
  // What is left are paths the listing left out, which are not in `docs`.
  for (const warning of warnings.values()) {
    entries.push(fromWarning(warning));
  }
  return entries.sort((a, b) =>
    Buffer.compare(Buffer.from(a.file), Buffer.from(b.file)),
  );
}

function otherWarnings(warnings: readonly IndexWarning[]) {
  return warnings.flatMap((warning) =>
    warning.kind === "extractor-problem"
      ? [
          {
            kind: warning.kind,
            file: warning.path,
            extractorId: warning.extractorId,
            problem: warning.problem,
            count: warning.count,
          },
        ]
      : [],
  );
}

/** Analysed docs by type, most docs first, then by name. */
function docTypeFields(docs: readonly IndexedDoc[]) {
  const counts = new Map<string, number>();
  let untypedDocs = 0;
  for (const { docType } of docs) {
    // Only analysed docs have a doc type.
    if (docType === undefined) continue;
    if (docType.from === "none") untypedDocs += 1;
    else counts.set(docType.type, (counts.get(docType.type) ?? 0) + 1);
  }
  const docTypes = [...counts]
    .sort(([a, x], [b, y]) => y - x || (a < b ? -1 : 1))
    .map(([type, count]) => ({ type, docs: count }));
  return { docTypes, untypedDocs };
}

function historyFields(history: HistoryOutcome) {
  if (history.kind === "failed") {
    return { status: history.kind, message: history.message };
  }
  if (history.kind === "skipped") {
    return { status: history.kind, reason: history.reason };
  }
  const { swaps } = history;
  return {
    status: history.kind,
    continued: history.continued,
    commitsListed: history.commitsListed,
    reachedLimit: history.reachedLimit,
    groupSwaps: history.groupSwaps,
    otherPairs: history.otherPairs,
    evidence: {
      groups: swaps.groups.map((group) => ({
        groupId: group.groupId,
        ...swapEvidenceFields(group),
      })),
      pairs: swaps.candidates.map((pair) => ({
        words: [...pair.words],
        ...swapEvidenceFields(pair),
      })),
      pairsOverLimit: swaps.pairsOverLimit,
      inCode: swaps.inCode,
      inMarkup: swaps.inMarkup,
    },
  };
}

export function indexJsonFields(input: IndexJsonInput) {
  const { index, commitDate, history, pending } = input;
  const { prod, stats, pruned } = index;
  return {
    prodBranch: prod.branch,
    prodRef: prod.ref,
    prodCommit: prod.commit,
    prodCommitDate: commitDate,
    freshness: index.freshness,
    cacheRebuilt: index.cacheRebuilt,
    prunedFiles:
      pruned === undefined
        ? null
        : pruned.manifests + pruned.savedIndexes + pruned.blobs,
    docs: {
      listed: stats.docs,
      uniqueContents: stats.blobs,
      analysed: stats.analysed,
      fromCache: stats.fromCache,
      sameContent: stats.sameContent,
      skipped: stats.skipped,
      nonEnglish: stats.nonEnglish,
      tooLarge: stats.tooLarge,
      missing: stats.missing,
    },
    ...docTypeFields(index.docs),
    skippedDocs: skippedDocs(index),
    otherWarnings: otherWarnings(index.warnings),
    // Warnings past the engine's limit. Above 0, `skippedDocs` can be incomplete.
    moreWarnings: index.moreWarnings,
    history: historyFields(history),
    suggestedPairs:
      pending.kind === "saved"
        ? {
            status: pending.kind,
            count: pending.pending.groups.length,
            overLimit: pending.pending.overLimit,
          }
        : { status: pending.kind, message: pending.message },
  };
}
