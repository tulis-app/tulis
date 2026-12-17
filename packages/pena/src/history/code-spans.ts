/** A stretch of the text that is code: from start (inclusive) to end (exclusive), in UTF-16 offsets. */
export interface CodeRange {
  readonly start: number;
  readonly end: number;
}

const BACKTICK = "`";
const TILDE = "~";

/** Where the fence marks of a line start, after white space and quote markers. */
function skipLinePrefix(text: string, from: number, to: number): number {
  let i = from;
  while (i < to) {
    const char = text[i];
    if (char === " " || char === "\t" || char === ">") {
      i += 1;
    } else {
      break;
    }
  }
  return i;
}

/** The length of the run of one character that starts at the offset. */
function runLength(
  text: string,
  from: number,
  to: number,
  char: string,
): number {
  let i = from;
  while (i < to && text[i] === char) {
    i += 1;
  }
  return i - from;
}

function isBlank(text: string, from: number, to: number): boolean {
  for (let i = from; i < to; i += 1) {
    const char = text[i];
    if (char !== " " && char !== "\t" && char !== "\r") {
      return false;
    }
  }
  return true;
}

/** The fence a line opens: its character and run length, or undefined. */
function openingFence(
  text: string,
  from: number,
  to: number,
): { readonly char: string; readonly length: number } | undefined {
  const marks = skipLinePrefix(text, from, to);
  const first = text[marks];
  if (marks >= to || (first !== BACKTICK && first !== TILDE)) {
    return undefined;
  }
  const length = runLength(text, marks, to, first);
  if (length < 3) {
    return undefined;
  }
  if (first === BACKTICK) {
    for (let i = marks + length; i < to; i += 1) {
      if (text[i] === BACKTICK) {
        return undefined;
      }
    }
  }
  return { char: first, length };
}

function closesFence(
  text: string,
  from: number,
  to: number,
  fence: { readonly char: string; readonly length: number },
): boolean {
  const marks = skipLinePrefix(text, from, to);
  const length = runLength(text, marks, to, fence.char);
  return length >= fence.length && isBlank(text, marks + length, to);
}

/** Adds the inline code spans of one line (not inside a fenced block). Linear. */
function addInlineSpans(
  text: string,
  from: number,
  to: number,
  ranges: CodeRange[],
): void {
  const starts: number[] = [];
  const lengths: number[] = [];
  let i = from;
  while (i < to) {
    if (text[i] === BACKTICK) {
      const length = runLength(text, i, to, BACKTICK);
      starts.push(i);
      lengths.push(length);
      i += length;
    } else {
      i += 1;
    }
  }
  if (starts.length < 2) {
    return;
  }
  // For each run, the next run of exactly the same length (-1 for none),
  // found from the right so no run is looked at more than once.
  const nextSame: number[] = new Array<number>(starts.length).fill(-1);
  const latest = new Map<number, number>();
  for (let k = starts.length - 1; k >= 0; k -= 1) {
    const length = lengths[k] ?? 0;
    nextSame[k] = latest.get(length) ?? -1;
    latest.set(length, k);
  }
  let k = 0;
  while (k < starts.length) {
    const close = nextSame[k] ?? -1;
    if (close === -1) {
      k += 1;
      continue;
    }
    ranges.push({
      start: starts[k] ?? 0,
      end: (starts[close] ?? 0) + (lengths[close] ?? 0),
    });
    k = close + 1;
  }
}

/** Every fenced code block and inline code span in the text, sorted by start, never overlapping. Linear. Never throws. */
export function findCodeRanges(text: string): readonly CodeRange[] {
  const ranges: CodeRange[] = [];
  let lineStart = 0;
  let fence: { readonly char: string; readonly length: number } | undefined;
  let fenceStart = 0;
  while (lineStart <= text.length) {
    const newline = text.indexOf("\n", lineStart);
    const lineEnd = newline === -1 ? text.length : newline;
    if (fence === undefined) {
      const opened = openingFence(text, lineStart, lineEnd);
      if (opened === undefined) {
        addInlineSpans(text, lineStart, lineEnd, ranges);
      } else {
        fence = opened;
        fenceStart = lineStart;
      }
    } else if (closesFence(text, lineStart, lineEnd, fence)) {
      ranges.push({ start: fenceStart, end: lineEnd });
      fence = undefined;
    }
    if (newline === -1) {
      break;
    }
    lineStart = newline + 1;
  }
  if (fence !== undefined) {
    ranges.push({ start: fenceStart, end: text.length });
  }
  return ranges;
}

/** True when the offset lies inside one of the ranges. Binary search. */
export function isInCode(
  ranges: readonly CodeRange[],
  offset: number,
): boolean {
  let low = 0;
  let high = ranges.length - 1;
  while (low <= high) {
    const middle = (low + high) >> 1;
    const range = ranges[middle];
    if (range === undefined) {
      return false;
    }
    if (offset < range.start) {
      high = middle - 1;
    } else if (offset >= range.end) {
      low = middle + 1;
    } else {
      return true;
    }
  }
  return false;
}
