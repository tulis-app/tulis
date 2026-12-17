import { diffLines, diffWords } from "diff";
import { normaliseNewlines } from "../text/normalise-newlines.js";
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

/** The result of comparing one block: the changes kept and how many were not. */
interface BlockResult {
  readonly changes: WordChange[];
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
): BlockResult | undefined {
  const parts: readonly Part[] | undefined = diffWords(removed, added, {
    maxEditLength: MAX_WORD_EDITS,
  });
  if (parts === undefined) {
    return undefined;
  }
  const changes: WordChange[] = [];
  let dropped = 0;
  let line = firstLine;
  const run = new WordRun();
  let runLine = firstLine;

  const endRun = (): void => {
    if (!run.active) {
      return;
    }
    const before = collapseWhiteSpace(run.removed);
    const after = collapseWhiteSpace(run.added);
    if (before !== "" || after !== "") {
      if (before.length > MAX_CHANGE_CHARS || after.length > MAX_CHANGE_CHARS) {
        dropped += 1;
      } else {
        changes.push({
          before,
          after,
          line: runLine + leadingNewlines(run.added),
        });
      }
    }
    line += countNewlines(run.added);
    run.removed = "";
    run.added = "";
    run.active = false;
  };

  for (const part of parts) {
    if (part.added !== true && part.removed !== true) {
      endRun();
      line += countNewlines(part.value);
      continue;
    }
    if (!run.active) {
      run.active = true;
      runLine = line;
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

  const changes: WordChange[] = [];
  let dropped = 0;
  let line = 1;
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
    const result = tooBig ? undefined : compareBlock(removed, added, line);
    if (result === undefined) {
      dropped += 1;
    } else {
      changes.push(...result.changes);
      dropped += result.dropped;
    }
    line += countNewlines(added);
  };

  for (const part of parts) {
    if (part.removed === true) {
      removedText.push(part.value);
    } else if (part.added === true) {
      addedText.push(part.value);
    } else {
      endBlock();
      line += countNewlines(part.value);
    }
  }
  endBlock();
  // A removal at the end of a doc is placed after the last line break, which
  // would point past the last line; keep every change on a line that exists.
  const lastLine = lastLineOf(newText);
  return {
    kind: "compared",
    changes: changes.map((change) => ({
      ...change,
      line: Math.min(change.line, lastLine),
    })),
    dropped,
  };
}
