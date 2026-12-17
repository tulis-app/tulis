import type {
  HistoryCommit,
  HistoryCommitEdits,
  NoisyCommitReason,
  RevertCommit,
} from "./history-model.js";

export interface NoisyCommitOptions {
  /** Integer, 1 or more: a commit changing more files than this is bulk. */
  readonly bulkCommitMaxFiles: number;
  /** Revert commits found in the same range, newest first. */
  readonly reverts: readonly RevertCommit[];
}

/**
 * The listed commits to leave out before any doc is read, by commit ID,
 * with the first reason that applies. Pure.
 */
export function findNoisyCommits(
  commits: readonly HistoryCommit[],
  options: NoisyCommitOptions,
): ReadonlyMap<string, NoisyCommitReason> {
  const { bulkCommitMaxFiles, reverts } = options;
  if (!Number.isInteger(bulkCommitMaxFiles) || bulkCommitMaxFiles < 1) {
    throw new Error("bulkCommitMaxFiles must be an integer of 1 or more.");
  }

  const revertIds = new Set<string>();
  for (const revert of reverts) {
    revertIds.add(revert.id);
  }

  const listedIds = new Set<string>();
  for (const commit of commits) {
    listedIds.add(commit.id);
  }

  // Only reverts that are in the listing mark the commits they name.
  const revertedIds = new Set<string>();
  for (const revert of reverts) {
    if (!listedIds.has(revert.id)) {
      continue;
    }
    for (const id of revert.revertedIds) {
      revertedIds.add(id);
    }
  }

  const noisy = new Map<string, NoisyCommitReason>();
  for (const commit of commits) {
    const reason = reasonFor(
      commit,
      revertIds,
      revertedIds,
      bulkCommitMaxFiles,
    );
    if (reason !== undefined) {
      noisy.set(commit.id, reason);
    }
  }
  return noisy;
}

function reasonFor(
  commit: HistoryCommit,
  revertIds: ReadonlySet<string>,
  revertedIds: ReadonlySet<string>,
  bulkCommitMaxFiles: number,
): NoisyCommitReason | undefined {
  if (revertIds.has(commit.id)) {
    return "revert";
  }
  if (revertedIds.has(commit.id)) {
    return "reverted";
  }
  if (commit.docsOverLimit || commit.filesChanged > bulkCommitMaxFiles) {
    return "bulk";
  }
  let added = false;
  let deleted = false;
  let modified = false;
  for (const change of commit.docChanges) {
    if (change.kind === "added") {
      added = true;
    } else if (change.kind === "deleted") {
      deleted = true;
    } else {
      modified = true;
    }
  }
  if (added && deleted && !modified) {
    return "renames-only";
  }
  return undefined;
}

const LETTER_OR_DIGIT = /[\p{L}\p{N}]/u;

/** True when the commit's edits show only formatting changes. Pure. */
export function isFormattingOnly(commit: HistoryCommitEdits): boolean {
  if (commit.edits.length === 0 || commit.skipped.length > 0) {
    return false;
  }
  for (const edit of commit.edits) {
    if (edit.dropped !== 0) {
      return false;
    }
    for (const change of edit.changes) {
      if (
        LETTER_OR_DIGIT.test(change.before) ||
        LETTER_OR_DIGIT.test(change.after)
      ) {
        return false;
      }
    }
  }
  return true;
}
