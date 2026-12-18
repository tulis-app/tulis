import { diffLines, diffWords } from "diff";
import { normaliseNewlines } from "../text/normalise-newlines.js";
import { findCodeRanges, isInCode } from "./code-spans.js";
import { findMarkupRanges, isInMarkup } from "./markup-spans.js";
import {
  MAX_CHANGE_CHARS,
  type WordChange,
  type WordChangeResult,
} from "./history-model.js";

/**
 * The most line edits (lines added plus lines removed) compared. Past it the
 * copies are too different. Two unrelated docs would otherwise spend their
 * time in the word step.
 */
export const MAX_LINE_EDITS = 800;

/** The most word edits compared inside one block of changed lines. */
export const MAX_WORD_EDITS = 400;

/** A block whose removed or added text is longer is not compared. */
export const MAX_BLOCK_CHARS = 20_000;

/** A diff part: only the fields this module reads. */
interface Part {
  readonly value: string;
  readonly added?: boolean;
  readonly removed?: boolean;
}

/** A change kept, with where it starts in the new text (UTF-16 offset). */
interface PlacedChange {
  readonly change: WordChange;
  readonly start: number;
}

/** The result of comparing one block: the changes kept and how many were not. */
interface BlockResult {
  readonly changes: PlacedChange[];
  readonly dropped: number;
}

function countNewlines(text: string): number {
  let count = 0;
  for (let i = text.indexOf("\n"); i !== -1; i = text.indexOf("\n", i + 1)) {
    count += 1;
  }
  return count;
}

/** The last line of the text: a final line break does not start a new line, and empty text has line 1. */
function lastLineOf(text: string): number {
  const lines = countNewlines(text) + 1;
  return text.endsWith("\n") ? Math.max(lines - 1, 1) : lines;
}

function isWhiteSpace(char: string): boolean {
  return char.trim() === "";
}

/** Line breaks in the white space at the start of the text. */
function leadingNewlines(text: string): number {
  let count = 0;
  for (const char of text) {
    if (!isWhiteSpace(char)) {
      break;
    }
    if (char === "\n") {
      count += 1;
    }
  }
  return count;
}

/** The length of the white space at the start of the text. */
function leadingWhiteSpace(text: string): number {
  let count = 0;
  for (const char of text) {
    if (!isWhiteSpace(char)) {
      break;
    }
    count += char.length;
  }
  return count;
}

/**
 * True when a change follows the previous one closely enough to be the other
 * half of one swap: only white space lies between them, or this change is a
 * pure addition or removal of words that could slide across the text between
 * them without changing it (the diff kept a run of repeated words and took
 * out its twin).
 */
function joinsPrevious(gap: string, before: string, after: string): boolean {
  const between = collapseWhiteSpace(gap);
  if (between === "") {
    return true;
  }
  const moved = before === "" ? after : after === "" ? before : "";
  return moved !== "" && between + " " + moved === moved + " " + between;
}

/** Turns each run of white space into one space and trims the ends. Linear. */
function collapseWhiteSpace(text: string): string {
  return text
    .split(/\s+/u)
    .filter((word) => word !== "")
    .join(" ");
}

/** One run of removed and added word parts between unchanged parts. */
class WordRun {
  removed = "";
  added = "";
  active = false;
}

/** Compares the removed and added text of one block, word by word. */
function compareBlock(
  removed: string,
  added: string,
  firstLine: number,
  firstOffset: number,
): BlockResult | undefined {
  const parts: readonly Part[] | undefined = diffWords(removed, added, {
    maxEditLength: MAX_WORD_EDITS,
  });
  if (parts === undefined) {
    return undefined;
  }
  const changes: PlacedChange[] = [];
  let dropped = 0;
  let line = firstLine;
  let offset = firstOffset;
  const run = new WordRun();
  let runLine = firstLine;
  let runOffset = firstOffset;
  // Whether a change was kept before in this block, and the unchanged text
  // seen since then.
  let hasPrevious = false;
  let gap = "";

  const endRun = (): void => {
    if (!run.active) {
      return;
    }
    const before = collapseWhiteSpace(run.removed);
    const after = collapseWhiteSpace(run.added);
    if (before !== "" || after !== "") {
      if (before.length > MAX_CHANGE_CHARS || after.length > MAX_CHANGE_CHARS) {
        dropped += 1;
        hasPrevious = false;
        gap = "";
      } else {
        changes.push({
          change: {
            before,
            after,
            line: runLine + leadingNewlines(run.added),
            inCode: false,
            inMarkup: false,
            nextToPrevious: hasPrevious && joinsPrevious(gap, before, after),
          },
          start: runOffset + leadingWhiteSpace(run.added),
        });
        hasPrevious = true;
        gap = "";
      }
    }
    line += countNewlines(run.added);
    offset += run.added.length;
    run.removed = "";
    run.added = "";
    run.active = false;
  };

  for (const part of parts) {
    if (part.added !== true && part.removed !== true) {
      endRun();
      line += countNewlines(part.value);
      offset += part.value.length;
      gap += part.value;
      continue;
    }
    if (!run.active) {
      run.active = true;
      runLine = line;
      runOffset = offset;
    }
    if (part.added === true) {
      run.added += part.value;
    } else {
      run.removed += part.value;
    }
  }
  endRun();
  return { changes, dropped };
}

/** Compares two copies of one doc and lists the words replaced, added or removed. Pure. Never throws for any pair of strings. */
export function findWordChanges(
  before: string,
  after: string,
): WordChangeResult {
  const oldText = normaliseNewlines(before);
  const newText = normaliseNewlines(after);
  if (oldText === newText) {
    return { kind: "compared", changes: [], dropped: 0 };
  }
  const parts: readonly Part[] | undefined = diffLines(oldText, newText, {
    ignoreNewlineAtEof: true,
    maxEditLength: MAX_LINE_EDITS,
  });
  if (parts === undefined) {
    return { kind: "too-different" };
  }

  const changes: PlacedChange[] = [];
  let dropped = 0;
  let line = 1;
  let offset = 0;
  let removedText: string[] = [];
  let addedText: string[] = [];

  const endBlock = (): void => {
    if (removedText.length === 0 && addedText.length === 0) {
      return;
    }
    const removed = removedText.join("");
    const added = addedText.join("");
    removedText = [];
    addedText = [];
    const tooBig =
      removed.length > MAX_BLOCK_CHARS || added.length > MAX_BLOCK_CHARS;
    const result = tooBig
      ? undefined
      : compareBlock(removed, added, line, offset);
    if (result === undefined) {
      dropped += 1;
    } else {
      changes.push(...result.changes);
      dropped += result.dropped;
    }
    line += countNewlines(added);
    offset += added.length;
  };

  for (const part of parts) {
    if (part.removed === true) {
      removedText.push(part.value);
    } else if (part.added === true) {
      addedText.push(part.value);
    } else {
      endBlock();
      line += countNewlines(part.value);
      offset += part.value.length;
    }
  }
  endBlock();
  // A removal at the end of a doc is placed after the last line break, which
  // would point past the last line; keep every change on a line that exists.
  const lastLine = lastLineOf(newText);
  const codeRanges = changes.length === 0 ? [] : findCodeRanges(newText);
  const markupRanges = changes.length === 0 ? [] : findMarkupRanges(newText);
  return {
    kind: "compared",
    changes: changes.map(({ change, start }) => {
      const inCode = isInCode(codeRanges, start);
      return {
        ...change,
        line: Math.min(change.line, lastLine),
        inCode,
        // Code wins: markup inside code is code.
        inMarkup: !inCode && isInMarkup(markupRanges, start),
      };
    }),
    dropped,
  };
}
