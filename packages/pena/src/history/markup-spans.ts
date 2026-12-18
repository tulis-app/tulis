import { isInCode, type CodeRange } from "./code-spans.js";

/**
 * Markup is text that holds addresses and tags, not words a writer chose:
 * link and image targets, reference definitions, web addresses, HTML tags and
 * template shortcodes. Link text and image alt text are prose and are not
 * markup. The scan is lenient and works on the raw Markdown of one line at a
 * time, so it never needs a full parse.
 */

function isWhiteSpace(char: string): boolean {
  return char.trim() === "";
}

/** Letters, as far as a tag name or a web address start needs them. */
function isAsciiLetter(char: string | undefined): boolean {
  return char !== undefined && /^[A-Za-z]$/u.test(char);
}

/** True when the text at the offset starts with the lower-case prefix, ignoring case. */
function startsWithIgnoringCase(
  text: string,
  at: number,
  to: number,
  prefix: string,
): boolean {
  if (at + prefix.length > to) {
    return false;
  }
  for (let k = 0; k < prefix.length; k += 1) {
    if ((text[at + k] ?? "").toLowerCase() !== prefix[k]) {
      return false;
    }
  }
  return true;
}

/** The end of the first closer on the line at or after the offset, or the line end. */
function endOfPair(
  text: string,
  from: number,
  to: number,
  first: string,
  second: string,
): number {
  for (let i = from; i + 1 < to; i += 1) {
    if (text[i] === first && text[i + 1] === second) {
      return i + 2;
    }
  }
  return to;
}

/** The end of a link target: just after its closing parenthesis, or the line end. One pair of inner parentheses is skipped as part of the target. */
function endOfLinkTarget(text: string, from: number, to: number): number {
  let depth = 0;
  for (let i = from; i < to; i += 1) {
    const char = text[i];
    if (char === "(") {
      depth += 1;
    } else if (char === ")") {
      if (depth === 0) {
        return i + 1;
      }
      depth -= 1;
    }
  }
  return to;
}

/** The end of an HTML tag or autolink: just after the next ">" on the line, or the line end. */
function endOfTag(text: string, from: number, to: number): number {
  for (let i = from; i < to; i += 1) {
    if (text[i] === ">") {
      return i + 1;
    }
  }
  return to;
}

/** The end of a bare web address: before the next white space, ")", ">" or "]". */
function endOfAddress(text: string, from: number, to: number): number {
  let i = from;
  while (i < to) {
    const char = text[i] ?? "";
    if (isWhiteSpace(char) || char === ")" || char === ">" || char === "]") {
      break;
    }
    i += 1;
  }
  return i;
}

function startsAddress(text: string, at: number, to: number): boolean {
  return (
    startsWithIgnoringCase(text, at, to, "http://") ||
    startsWithIgnoringCase(text, at, to, "https://") ||
    startsWithIgnoringCase(text, at, to, "www.")
  );
}

/** Where the markup that starts at the offset ends, or -1 when none starts there. */
function markupEnd(text: string, at: number, to: number): number {
  const char = text[at];
  const next = text[at + 1];
  if (char === "]" && next === "(") {
    return endOfLinkTarget(text, at + 2, to);
  }
  if (char === "<") {
    const isTag = isAsciiLetter(next) || next === "/" || next === "!";
    return isTag ? endOfTag(text, at + 1, to) : -1;
  }
  if (char === "{" && next === "{") {
    return endOfPair(text, at + 2, to, "}", "}");
  }
  if (char === "{" && next === "%") {
    return endOfPair(text, at + 2, to, "%", "}");
  }
  if (startsAddress(text, at, to)) {
    return Math.max(endOfAddress(text, at, to), at + 1);
  }
  return -1;
}

/**
 * Where the destination of a reference definition starts when the line is
 * one (`[label]: destination`), or -1. A footnote (`[^1]: text`) is prose.
 */
function definitionTarget(text: string, from: number, to: number): number {
  let i = from;
  while (i < to && i < from + 3 && text[i] === " ") {
    i += 1;
  }
  if (text[i] !== "[" || i + 1 >= to || text[i + 1] === "^") {
    return -1;
  }
  i += 1;
  const labelStart = i;
  while (i < to && text[i] !== "]") {
    i += 1;
  }
  if (i >= to || i === labelStart || text[i + 1] !== ":") {
    return -1;
  }
  i += 2;
  while (i < to && (text[i] === " " || text[i] === "\t")) {
    i += 1;
  }
  return i < to ? i : -1;
}

/** Adds the markup ranges of one line. Each position is looked at once: a range found is jumped over. */
function addLineRanges(
  text: string,
  from: number,
  to: number,
  ranges: CodeRange[],
): void {
  const target = definitionTarget(text, from, to);
  if (target !== -1) {
    ranges.push({ start: target, end: to });
    return;
  }
  let i = from;
  while (i < to) {
    const end = markupEnd(text, i, to);
    if (end === -1) {
      i += 1;
    } else {
      ranges.push({ start: i, end });
      i = end;
    }
  }
}

/**
 * Every stretch of markup in the Markdown text, sorted by start, never
 * overlapping. An opener with no closer on its line runs to the end of the
 * line. Linear. Never throws.
 */
export function findMarkupRanges(text: string): readonly CodeRange[] {
  const ranges: CodeRange[] = [];
  let lineStart = 0;
  while (lineStart <= text.length) {
    const newline = text.indexOf("\n", lineStart);
    const lineEnd = newline === -1 ? text.length : newline;
    // A carriage return before the line break is not part of the line.
    const contentEnd =
      lineEnd > lineStart && text[lineEnd - 1] === "\r" ? lineEnd - 1 : lineEnd;
    addLineRanges(text, lineStart, contentEnd, ranges);
    if (newline === -1) {
      break;
    }
    lineStart = newline + 1;
  }
  return ranges;
}

/** True when the offset lies inside one of the markup ranges. Binary search. */
export function isInMarkup(
  ranges: readonly CodeRange[],
  offset: number,
): boolean {
  return isInCode(ranges, offset);
}
