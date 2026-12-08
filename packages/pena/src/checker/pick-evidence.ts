import { sortByPath } from "../indexer/list-docs.js";
import type { IndexedDoc } from "../indexer/build-index.js";
import type { CheckOutcome, CountsScope } from "./check-model.js";
import {
  MAX_CHECK_EVIDENCE,
  storedLineKey,
  type CheckEvidence,
  type CheckEvidenceRequest,
  type EvidenceLine,
  type StoredLines,
  type StoredTemplateLine,
} from "./evidence-model.js";

const DEFAULT_MAX_READS_IN_FLIGHT = 16;

/** Key of a scope as it is judged for requests: the full scope, including why a repo scope was used. */
function scopeKey(scope: CountsScope): string {
  return scope.kind === "doc-type"
    ? JSON.stringify(["doc-type", scope.docType])
    : JSON.stringify(["repo", scope.reason]);
}

/** One request per distinct (dimension, winner, scope) among the flags, in the order of each one's first flag. */
export function evidenceRequestsFor(
  outcome: CheckOutcome,
): CheckEvidenceRequest[] {
  const seen = new Set<string>();
  const requests: CheckEvidenceRequest[] = [];
  for (const flag of outcome.flags) {
    const { dimension, scope } = flag.verdict;
    const key = JSON.stringify([dimension, flag.winner, scopeKey(scope)]);
    if (seen.has(key)) continue;
    seen.add(key);
    requests.push({ dimension, value: flag.winner, scope });
  }
  return requests;
}

function folderOf(path: string): string {
  const slash = path.lastIndexOf("/");
  return slash === -1 ? "" : path.slice(0, slash);
}

/** Newer first, undated last. */
function compareTimeDesc(a: number | undefined, b: number | undefined): number {
  if (a === b) return 0;
  if (a === undefined) return 1;
  if (b === undefined) return -1;
  return b - a;
}

/** Takes the first doc of each folder, then the second of each, and so on. Docs must be in path order. */
function spreadAcrossFolders(docs: readonly IndexedDoc[]): IndexedDoc[] {
  const byFolder = new Map<string, IndexedDoc[]>();
  for (const doc of docs) {
    const folder = folderOf(doc.path);
    const bucket = byFolder.get(folder);
    if (bucket === undefined) byFolder.set(folder, [doc]);
    else bucket.push(doc);
  }
  let active = sortByPath(
    [...byFolder.keys()].map((folder) => ({ path: folder })),
  ).map((entry) => byFolder.get(entry.path) ?? []);
  const spread: IndexedDoc[] = [];
  for (let round = 0; active.length > 0; round += 1) {
    for (const bucket of active) {
      const doc = bucket[round];
      if (doc !== undefined) spread.push(doc);
    }
    active = active.filter((bucket) => bucket.length > round + 1);
  }
  return spread;
}

/**
 * Analysed docs other than the page itself, in evidence order:
 * 1. docs in exactly the page's folder (path minus its last segment; "" for the root), newest first, then by path;
 * 2. all other docs, newest first, undated docs last; within each run of equal time (and within the undated run), spread across folders: take the first doc (path order) of each folder, folders in path order, then the second doc of each, and so on.
 */
export function orderEvidenceDocs(
  docs: readonly IndexedDoc[],
  pagePath: string,
  dates: ReadonlyMap<string, number>,
): IndexedDoc[] {
  const pageFolder = folderOf(pagePath);
  const candidates = sortByPath(
    docs.filter((doc) => doc.outcome === "analysed" && doc.path !== pagePath),
  );
  const sameFolder: IndexedDoc[] = [];
  const others: IndexedDoc[] = [];
  for (const doc of candidates) {
    if (folderOf(doc.path) === pageFolder) sameFolder.push(doc);
    else others.push(doc);
  }
  // Array.prototype.sort is stable, so equal times keep path order.
  const byTime = (a: IndexedDoc, b: IndexedDoc): number =>
    compareTimeDesc(dates.get(a.path), dates.get(b.path));
  sameFolder.sort(byTime);
  others.sort(byTime);

  const ordered = sameFolder;
  let start = 0;
  while (start < others.length) {
    const time = dates.get(others[start]?.path ?? "");
    let end = start + 1;
    while (end < others.length && dates.get(others[end]?.path ?? "") === time) {
      end += 1;
    }
    ordered.push(...spreadAcrossFolders(others.slice(start, end)));
    start = end;
  }
  return ordered;
}

export interface PickCheckEvidenceOptions {
  /** Already in evidence order (orderEvidenceDocs). */
  readonly docs: readonly IndexedDoc[];
  readonly requests: readonly CheckEvidenceRequest[];
  /** Resolves undefined for a missing, damaged or unusable entry. Called at most once per blob. */
  readonly readLines: (blobId: string) => Promise<StoredLines | undefined>;
  /** Default 16. Integer, 1 or more. */
  readonly maxReadsInFlight?: number;
  /** templateHash of each template to find example sentences for (repo-wide). */
  readonly templateHashes?: readonly string[];
  /**
   * The sentence as written for a doc's stored template line, or undefined
   * when it cannot be read (the doc then counts as unavailable). Only called
   * for docs that are picked.
   */
  readonly readTemplateText?: (
    doc: IndexedDoc,
    line: StoredTemplateLine,
  ) => Promise<string | undefined>;
}

/** What a request looks at: its (dimension, value) line key and the docs its scope takes. */
interface Slot {
  readonly lineKey: string;
  readonly scope: CountsScope;
  readonly lines: EvidenceLine[];
}

function matchesScope(doc: IndexedDoc, scope: CountsScope): boolean {
  if (doc.outcome !== "analysed") return false;
  if (scope.kind === "repo") return true;
  return (
    doc.docType !== undefined &&
    doc.docType.from !== "none" &&
    doc.docType.type === scope.docType
  );
}

/** Key by value: dimension, value and the scope that picks docs (repo reasons do not change the docs). */
function slotKey(request: CheckEvidenceRequest): string {
  const scope =
    request.scope.kind === "doc-type"
      ? ["doc-type", request.scope.docType]
      : ["repo"];
  return JSON.stringify([request.dimension, request.value, scope]);
}

export async function pickCheckEvidence(
  options: PickCheckEvidenceOptions,
): Promise<Omit<CheckEvidence, "datesStatus">> {
  const maxReads = options.maxReadsInFlight ?? DEFAULT_MAX_READS_IN_FLIGHT;
  if (!Number.isInteger(maxReads) || maxReads < 1) {
    throw new RangeError("maxReadsInFlight must be an integer, 1 or more");
  }

  const slots = new Map<string, Slot>();
  for (const request of options.requests) {
    const key = slotKey(request);
    if (slots.has(key)) continue;
    slots.set(key, {
      lineKey: storedLineKey(request.dimension, request.value),
      scope: request.scope,
      lines: [],
    });
  }
  const slotList = [...slots.values()];

  const templateSlots = new Map<string, EvidenceLine[]>();
  for (const hash of options.templateHashes ?? []) {
    if (!templateSlots.has(hash)) templateSlots.set(hash, []);
  }
  const openTemplateHashes = (): string[] =>
    [...templateSlots].flatMap(([hash, lines]) =>
      lines.length < MAX_CHECK_EVIDENCE ? [hash] : [],
    );

  const openSlotsFor = (doc: IndexedDoc): Slot[] =>
    slotList.filter(
      (slot) =>
        slot.lines.length < MAX_CHECK_EVIDENCE && matchesScope(doc, slot.scope),
    );
  const allFull = (): boolean =>
    slotList.every((slot) => slot.lines.length >= MAX_CHECK_EVIDENCE) &&
    openTemplateHashes().length === 0;

  const reads = new Map<string, Promise<StoredLines | undefined>>();
  const readOnce = (blobId: string): Promise<StoredLines | undefined> => {
    let read = reads.get(blobId);
    if (read === undefined) {
      read = options.readLines(blobId);
      reads.set(blobId, read);
    }
    return read;
  };

  // Template examples come from any analysed doc, whatever its doc type.
  const wantsTemplates = (doc: IndexedDoc): boolean =>
    doc.outcome === "analysed" && openTemplateHashes().length > 0;

  let unavailableDocs = 0;
  let next = 0;
  while (next < options.docs.length && !allFull()) {
    const window: IndexedDoc[] = [];
    while (next < options.docs.length && window.length < maxReads) {
      const doc = options.docs[next];
      next += 1;
      if (doc === undefined) continue;
      if (openSlotsFor(doc).length > 0 || wantsTemplates(doc)) window.push(doc);
    }
    const results = await Promise.all(
      window.map((doc) => readOnce(doc.blobId)),
    );
    for (const [index, doc] of window.entries()) {
      if (allFull()) break;
      // Slots can fill inside the window; judge each doc as if read alone.
      const open = openSlotsFor(doc);
      const openHashes = wantsTemplates(doc) ? openTemplateHashes() : [];
      if (open.length === 0 && openHashes.length === 0) continue;
      const stored = results[index];
      if (stored === undefined || stored.syntax !== doc.syntax) {
        unavailableDocs += 1;
        continue;
      }
      for (const slot of open) {
        const found = stored.lines.get(slot.lineKey);
        if (found === undefined) continue;
        slot.lines.push({
          file: doc.path,
          line: found.line,
          text: found.text,
        });
      }
      let textFailed = false;
      for (const hash of openHashes) {
        const found = stored.templates?.get(hash);
        if (found === undefined) continue;
        const text = await options.readTemplateText?.(doc, found);
        if (text === undefined) {
          textFailed = true;
          continue;
        }
        templateSlots
          .get(hash)
          ?.push({ file: doc.path, line: found.line, text });
      }
      // One doc counts once, however many of its templates could not be read.
      if (textFailed) unavailableDocs += 1;
    }
  }

  return {
    unavailableDocs,
    get(request: CheckEvidenceRequest): readonly EvidenceLine[] {
      return slots.get(slotKey(request))?.lines ?? [];
    },
    getTemplate(hash: string): readonly EvidenceLine[] {
      return templateSlots.get(hash) ?? [];
    },
  };
}
