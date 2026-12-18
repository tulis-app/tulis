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
  /**
   * True when the change starts inside a fenced code block or an inline code
   * span of the new text. For a pure removal, where the words used to be.
   */
  readonly inCode: boolean;
  /**
   * True when the change starts inside markup of the new text (a link or
   * image target, a reference definition, a web address, an HTML tag or a
   * template shortcode), and not inside code. For a pure removal, where the
   * words used to be. Link text and image alt text are prose, not markup.
   */
  readonly inMarkup: boolean;
  /**
   * True when this change and the previous one in the list sit in the same
   * block of changed lines, and either nothing but white space lies between
   * them, or this change is a pure addition or removal that could slide to
   * the other side of the unchanged words between the two without changing
   * the text (its words then the gap read the same as the gap then its
   * words, white space aside). The word diff
   * splits one swap in two this way when a word repeats: "log in in the" to
   * "login in the" comes out as "log" to "login", then "in" to nothing.
   */
  readonly nextToPrevious: boolean;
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

/** Most reverted commit IDs kept for one revert commit. */
export const MAX_REVERTED_IDS = 20;

/** A commit whose message says it undoes earlier work. */
export interface RevertCommit {
  /** Full object ID. */
  readonly id: string;
  /**
   * The full object IDs its message names in "This reverts commit <id>"
   * lines, in message order, without repeats, at most MAX_REVERTED_IDS.
   * Empty when the message only has a `Revert "..."` title.
   */
  readonly revertedIds: readonly string[];
}

/**
 * Why a commit's edits are left out of what history counts, in the order the
 * filter checks them: the first that applies is the one given.
 */
export type NoisyCommitReason =
  /** It undoes an earlier commit. */
  | "revert"
  /** A later commit in the same read undoes it. */
  | "reverted"
  /** It changed more files (of any kind) than the bulk limit. */
  | "bulk"
  /** It added and deleted docs but edited none: docs moved or renamed. */
  | "renames-only"
  /** It edited docs, but no word change has a letter or a digit on either side. */
  | "formatting-only";

/** A listed commit the filter left out, and why. */
export interface SkippedCommit {
  /** Full object ID. */
  readonly id: string;
  readonly reason: NoisyCommitReason;
}

/** What one history read gives back. */
export interface HistoryRead {
  /** Newest first. Commits the noisy commit filter left out are not here. */
  readonly commits: readonly HistoryCommitEdits[];
  /** Listed commits left out as noisy, newest first. */
  readonly skippedCommits: readonly SkippedCommit[];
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

/** Most words on either side of a swap. */
export const MAX_SWAP_WORDS = 3;

/** Most candidate pairs kept from one set of commits. */
export const MAX_CANDIDATE_PAIRS = 20_000;

/** Most example places kept for one group or candidate pair. */
export const MAX_SWAP_EXAMPLES = 3;

/** Where one swap was made. */
export interface SwapPlace {
  /** Full object ID of the commit. */
  readonly commit: string;
  readonly path: string;
  /** The line in the doc as the commit left it, counting from 1. */
  readonly line: number;
}

/** Swaps made in one direction: from one wording to another. */
export interface SwapDirection {
  /**
   * The wording taken out. For a known group, the variant as written in the
   * group; for a candidate pair, its swap spelling (see CandidatePair).
   */
  readonly from: string;
  /** The wording put in, written the same way. */
  readonly to: string;
  /** Swaps found, one per word change (two on one line count as two). */
  readonly swaps: number;
  /** Commits with at least one of these swaps. */
  readonly commits: number;
  /** Committer time of the newest of those commits, Unix seconds. */
  readonly newestTime: number;
}

/** Swaps between the wordings of one group or pair, in every direction. */
export interface SwapEvidence {
  /** Most swaps first, then by from, then by to. */
  readonly directions: readonly SwapDirection[];
  /** Commits with at least one swap in any direction. */
  readonly commits: number;
  /** Up to MAX_SWAP_EXAMPLES places, in the order the commits were given (newest first). */
  readonly examples: readonly SwapPlace[];
}

/** Evidence that editors replaced one variant of a known group with another. */
export interface GroupSwaps extends SwapEvidence {
  readonly groupId: string;
}

/**
 * Two wordings that no known group links, swapped for each other. Written in
 * swap spelling: NFC, lower case, U+2010 and U+2011 as "-", soft hyphens
 * removed, U+2019 as "'", runs of white space as one space, ends trimmed.
 */
export interface CandidatePair extends SwapEvidence {
  /** The two wordings, sorted (code unit order), never equal. */
  readonly words: readonly [string, string];
}

/** What looking for swaps in a list of commits gives back. */
export interface SwapResult {
  /** Groups with at least one swap, in the order the groups were given. */
  readonly groups: readonly GroupSwaps[];
  /** Most commits first, then most swaps, then by words. */
  readonly candidates: readonly CandidatePair[];
  /**
   * Swaps not kept because they made a new candidate pair after
   * MAX_CANDIDATE_PAIRS pairs were already kept.
   */
  readonly pairsOverLimit: number;
  /** Changes left out because they were inside code. */
  readonly inCode: number;
  /** Changes left out because they were inside markup (and not code). */
  readonly inMarkup: number;
}
