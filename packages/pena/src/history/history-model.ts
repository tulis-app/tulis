import type { TreeChange } from "../git/diff-tree.js";

/**
 * The shapes the history read works with: the commits listed from the prod
 * branch, the word changes found in one edited doc, and what a whole read
 * gives back. Plain data, so a later step can store it as JSON.
 */

/** Most doc changes kept for one commit. Past it, the list is dropped. */
export const MAX_DOC_CHANGES_PER_COMMIT = 1_000;

/** Most characters kept on either side of one word change. */
export const MAX_CHANGE_CHARS = 100;

/** One commit on the prod branch, as the history listing gives it. */
export interface HistoryCommit {
  /** Full object ID. */
  readonly id: string;
  /** Committer time, Unix seconds. */
  readonly time: number;
  /**
   * Every path the commit changed: docs, other files, links, submodules and
   * unsafe paths alike.
   */
  readonly filesChanged: number;
  /**
   * The regular files the commit changed whose path is a doc, in git's order.
   * Empty when docsOverLimit is true.
   */
  readonly docChanges: readonly TreeChange[];
  /** True when the commit changed more than MAX_DOC_CHANGES_PER_COMMIT docs. */
  readonly docsOverLimit: boolean;
}

/** What listing the history gives back. */
export type HistoryListing =
  | {
      readonly kind: "listed";
      /** Newest first, as git log gives them. Merge commits are left out. */
      readonly commits: readonly HistoryCommit[];
      /** True when maxCommits was reached, so older commits may be left. */
      readonly reachedLimit: boolean;
    }
  /** The commit to start after is not in this repo. */
  | { readonly kind: "since-missing" };

/** One place where words were replaced, added or removed. */
export interface WordChange {
  /**
   * The words taken out, with runs of white space (line breaks too) turned
   * into one space and the ends trimmed. Empty for a pure addition.
   */
  readonly before: string;
  /** The words put in, written the same way. Empty for a pure removal. */
  readonly after: string;
  /**
   * The line in the new text where the change starts, counting from 1. For a
   * pure removal, the line where the words used to be.
   */
  readonly line: number;
}

/** What comparing two copies of one doc gives back. */
export type WordChangeResult =
  | {
      readonly kind: "compared";
      /** In text order. */
      readonly changes: readonly WordChange[];
      /**
       * Changes found but not kept: a side over MAX_CHANGE_CHARS, or a block
       * of changed lines too large or too different to compare word by word.
       */
      readonly dropped: number;
    }
  /** The copies differ in too many lines to compare cheaply. */
  | { readonly kind: "too-different" };

/** The word changes of one edited doc in one commit. */
export interface HistoryDocEdit {
  readonly path: string;
  readonly changes: readonly WordChange[];
  readonly dropped: number;
}

/** Why an edited doc gave no word changes. */
export type HistoryDocSkipReason =
  /** One of the two copies is over the size limit. */
  | "too-large"
  /** One of the two copies is not in this repo (a partial clone). */
  | "missing"
  /** One of the two copies is not valid UTF-8 text. */
  | "not-text"
  /** The copies differ in too many lines to compare cheaply. */
  | "too-different";

/** One commit with the word changes of every doc it edited. */
export interface HistoryCommitEdits {
  readonly commit: HistoryCommit;
  /** Edited docs (kind "modified") only, in the commit's order. */
  readonly edits: readonly HistoryDocEdit[];
  /** Edited docs that gave no word changes, and why. */
  readonly skipped: readonly {
    readonly path: string;
    readonly reason: HistoryDocSkipReason;
  }[];
}

/** What one history read gives back. */
export interface HistoryRead {
  /** Newest first. */
  readonly commits: readonly HistoryCommitEdits[];
  /**
   * The commit the read started after: the saved resume point, or undefined
   * when there was none or it was no longer in the repo.
   */
  readonly startedAfter: string | undefined;
  /** True when a saved resume point was not in the repo, so the read started over. */
  readonly restarted: boolean;
  /** True when maxCommits was reached, so older commits may be left. */
  readonly reachedLimit: boolean;
  /** The prod commit the read went up to; save it once the results are stored. */
  readonly readUpTo: string;
}
