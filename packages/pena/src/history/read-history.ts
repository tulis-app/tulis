import { readHistoryState, writeHistoryState } from "../cache/history-state.js";
import type { OpenCache } from "../cache/open-cache.js";
import {
  DEFAULT_MAX_BLOB_BYTES,
  openBlobReader,
  type BlobReader,
  type BlobResult,
} from "../git/blob-reader.js";
import type { GitRunner } from "../git/git-runner.js";
import {
  DEFAULT_HISTORY_LIST_TIMEOUT_MS,
  listHistoryCommits,
} from "../git/history-log.js";
import type { TreeChange } from "../git/diff-tree.js";
import { checkObjectId } from "../git/ref-name.js";
import {
  type HistoryCommit,
  type HistoryCommitEdits,
  type HistoryDocEdit,
  type HistoryDocSkipReason,
  type HistoryListing,
  type HistoryRead,
} from "./history-model.js";
import { findWordChanges } from "./word-changes.js";

export interface ReadHistoryOptions {
  readonly runner: GitRunner;
  readonly cache: OpenCache;
  /** Full object ID. */
  readonly prodCommit: string;
  readonly isDoc: (path: string) => boolean;
  /** Integer, 1 or more. */
  readonly maxCommits: number;
  /** Integer, 0 or more. Default DEFAULT_MAX_BLOB_BYTES. */
  readonly maxBlobBytes?: number;
  /** Integer, 1 or more. Default DEFAULT_HISTORY_LIST_TIMEOUT_MS. */
  readonly listTimeoutMs?: number;
}

function checkLimit(name: string, value: number, least: number): void {
  if (!Number.isInteger(value) || value < least) {
    throw new Error(`${name} must be an integer of ${String(least)} or more`);
  }
}

function isEditedDoc(change: TreeChange): boolean {
  return (
    change.kind === "modified" &&
    change.oldBlobId !== undefined &&
    change.newBlobId !== undefined
  );
}

/** True when some commit has an edited doc to read, so a blob reader is worth starting. */
function hasDocsToRead(commits: readonly HistoryCommit[]): boolean {
  return commits.some((commit) => commit.docChanges.some(isEditedDoc));
}

/** The text of a blob, or undefined when it is not valid UTF-8. */
function decode(content: Buffer): string | undefined {
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(content);
  } catch {
    return undefined;
  }
}

/** Why a pair of blobs cannot be compared, or the two texts. */
function toTexts(
  before: BlobResult,
  after: BlobResult,
): { readonly before: string; readonly after: string } | HistoryDocSkipReason {
  if (before.kind === "too-large" || after.kind === "too-large") {
    return "too-large";
  }
  if (before.kind === "missing" || after.kind === "missing") {
    return "missing";
  }
  const beforeText = decode(before.content);
  const afterText = decode(after.content);
  if (beforeText === undefined || afterText === undefined) {
    return "not-text";
  }
  return { before: beforeText, after: afterText };
}

type DocOutcome =
  { readonly edit: HistoryDocEdit } | { readonly skip: HistoryDocSkipReason };

/** Reads both copies of one doc together, so only two copies are held. */
async function compareDoc(
  reader: BlobReader,
  change: TreeChange,
  oldBlobId: string,
  newBlobId: string,
): Promise<DocOutcome> {
  const [before, after] = await Promise.all([
    reader.read(oldBlobId),
    reader.read(newBlobId),
  ]);
  const texts = toTexts(before, after);
  if (typeof texts === "string") {
    return { skip: texts };
  }
  const result = findWordChanges(texts.before, texts.after);
  if (result.kind === "too-different") {
    return { skip: "too-different" };
  }
  return {
    edit: {
      path: change.path,
      changes: result.changes,
      dropped: result.dropped,
    },
  };
}

async function readCommit(
  reader: BlobReader,
  commit: HistoryCommit,
): Promise<HistoryCommitEdits> {
  const edits: HistoryDocEdit[] = [];
  const skipped: { path: string; reason: HistoryDocSkipReason }[] = [];
  // A commit with too many docs has an empty docChanges, so it reads nothing.
  for (const change of commit.docChanges) {
    const { oldBlobId, newBlobId } = change;
    if (
      change.kind !== "modified" ||
      oldBlobId === undefined ||
      newBlobId === undefined
    ) {
      continue;
    }
    const outcome = await compareDoc(reader, change, oldBlobId, newBlobId);
    if ("edit" in outcome) {
      edits.push(outcome.edit);
    } else {
      skipped.push({ path: change.path, reason: outcome.skip });
    }
  }
  return { commit, edits, skipped };
}

/**
 * Reads every commit of a listing with one blob reader. The reader is closed
 * in every case: after a good read a close error rejects, after a failed read
 * the first error wins.
 */
async function readCommits(
  runner: GitRunner,
  commits: readonly HistoryCommit[],
  maxBlobBytes: number,
): Promise<HistoryCommitEdits[]> {
  if (!hasDocsToRead(commits)) {
    return commits.map((commit) => ({ commit, edits: [], skipped: [] }));
  }
  const reader = openBlobReader(runner, { maxBlobBytes });
  const results: HistoryCommitEdits[] = [];
  let failure: { readonly error: unknown } | undefined;
  try {
    for (const commit of commits) {
      results.push(await readCommit(reader, commit));
    }
  } catch (error) {
    failure = { error };
  }
  try {
    await reader.close();
  } catch (error) {
    failure ??= { error };
  }
  if (failure !== undefined) {
    throw failure.error;
  }
  return results;
}

/**
 * Lists the prod branch commits since the saved resume point (all of the
 * newest ones when there is none) and finds the word changes in every doc
 * each one edited. Never writes the resume point: save it with
 * saveHistoryProgress once the results are stored, so a stopped read is
 * simply done again.
 *
 * A saved point that is not in the repo (or has the wrong length) starts the
 * read over from the newest commits; `restarted` says so only for the first.
 * Added and deleted docs give no word changes. Rejects with Error, before git
 * starts, for a bad option; with GitCommandError for git problems and with
 * CacheError when a link is on the way to the cache.
 */
export async function readHistory(
  options: ReadHistoryOptions,
): Promise<HistoryRead> {
  const { runner, cache, prodCommit, isDoc, maxCommits } = options;
  const maxBlobBytes = options.maxBlobBytes ?? DEFAULT_MAX_BLOB_BYTES;
  const timeoutMs = options.listTimeoutMs ?? DEFAULT_HISTORY_LIST_TIMEOUT_MS;
  checkObjectId(prodCommit);
  checkLimit("maxCommits", maxCommits, 1);
  checkLimit("maxBlobBytes", maxBlobBytes, 0);
  checkLimit("listTimeoutMs", timeoutMs, 1);

  const { lastCommit } = await readHistoryState(cache);
  const saved =
    lastCommit?.length === prodCommit.length ? lastCommit : undefined;
  const list = (sinceCommit: string | undefined): Promise<HistoryListing> =>
    listHistoryCommits(runner, {
      prodCommit,
      ...(sinceCommit === undefined ? {} : { sinceCommit }),
      isDoc,
      maxCommits,
      timeoutMs,
    });

  let listing = await list(saved);
  let restarted = false;
  let startedAfter = saved;
  if (listing.kind === "since-missing") {
    restarted = true;
    startedAfter = undefined;
    listing = await list(undefined);
  }
  if (listing.kind !== "listed") {
    throw new Error("The history could not be listed.");
  }
  return {
    commits: await readCommits(runner, listing.commits, maxBlobBytes),
    startedAfter,
    restarted,
    reachedLimit: listing.reachedLimit,
    readUpTo: prodCommit,
  };
}

/** Saves where the read went up to. Call it once the results are stored. */
export async function saveHistoryProgress(
  cache: OpenCache,
  read: HistoryRead,
): Promise<void> {
  await writeHistoryState(cache, { lastCommit: read.readUpTo });
}
