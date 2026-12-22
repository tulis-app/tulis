import type { CheckFlag } from "../checker/check-model.js";
import type { SourceRange } from "../markdown/ignored-ranges.js";
import type { FixEdit } from "./fix-model.js";
import { isUsableRange } from "./source-range.js";

const CURLY_DOUBLE_OPEN = String.fromCodePoint(0x201c);
const CURLY_DOUBLE_CLOSE = String.fromCodePoint(0x201d);
const CURLY_SINGLE_OPEN = String.fromCodePoint(0x2018);
const CURLY_SINGLE_CLOSE = String.fromCodePoint(0x2019);

/** Characters a sentence may end with that already count as punctuation. */
const SENTENCE_ENDINGS = new Set([
  ".",
  "!",
  "?",
  ":",
  ";",
  ",",
  String.fromCodePoint(0x2026),
]);

function isBlank(char: string | undefined): boolean {
  return char === " " || char === "\t";
}

/** The end of the line that holds `from`, before any carriage return. */
function lineEndFrom(source: string, from: number): number {
  const newline = source.indexOf("\n", from);
  let end = newline === -1 ? source.length : newline;
  if (end > from && source[end - 1] === "\r") end -= 1;
  return end;
}

/** Only spaces and tabs from `from` to `end`? */
function onlyBlanks(source: string, from: number, end: number): boolean {
  for (let i = from; i < end; i += 1) {
    if (!isBlank(source[i])) return false;
  }
  return true;
}

function edit(
  flag: CheckFlag,
  start: number,
  end: number,
  text: string,
): FixEdit {
  return {
    range: { start, end },
    text,
    checkId: flag.observation.dimension,
  };
}

function isClosingChar(char: string | undefined): boolean {
  return (
    char === "*" ||
    char === "_" ||
    char === "`" ||
    char === '"' ||
    char === "'" ||
    char === ")" ||
    char === "]" ||
    char === CURLY_DOUBLE_CLOSE ||
    char === CURLY_SINGLE_CLOSE
  );
}

/** The `)` that ends a link target starting at `from`, or undefined. */
function linkTargetEnd(
  source: string,
  from: number,
  end: number,
): number | undefined {
  for (let i = from; i < end; i += 1) {
    const char = source[i];
    if (char === ")") return i;
    if (isBlank(char)) return undefined;
  }
  return undefined;
}

/** The `]` that ends a reference label starting at `from`, or undefined. */
function referenceEnd(
  source: string,
  from: number,
  end: number,
): number | undefined {
  for (let i = from; i < end; i += 1) {
    const char = source[i];
    if (char === "]") return i;
    if (char === "[") return undefined;
  }
  return undefined;
}

/**
 * Skips closing marks from `from`: emphasis, code, closing quotes and
 * brackets, and a link or image tail. Returns the offset after them, or
 * undefined when a link tail is not well formed.
 */
function skipClosingMarks(
  source: string,
  from: number,
  end: number,
): number | undefined {
  let i = from;
  while (i < end) {
    const char = source[i];
    if (char === "*" || char === "_") {
      i += source[i + 1] === char && i + 1 < end ? 2 : 1;
    } else if (char === "]" && source[i + 1] === "(") {
      const close = linkTargetEnd(source, i + 2, end);
      if (close === undefined) return undefined;
      i = close + 1;
    } else if (char === "]" && source[i + 1] === "[") {
      const close = referenceEnd(source, i + 2, end);
      if (close === undefined) return undefined;
      i = close + 1;
    } else if (isClosingChar(char)) {
      i += 1;
    } else {
      break;
    }
  }
  return i;
}

/** The last character at or before `before` that is not a closing mark. */
function lastTextIndex(
  source: string,
  floor: number,
  before: number,
): number | undefined {
  let i = before - 1;
  while (i >= floor && isClosingChar(source[i])) i -= 1;
  return i >= floor ? i : undefined;
}

function stepEndPunctEdits(
  flag: CheckFlag,
  source: string,
): readonly FixEdit[] | undefined {
  const { value } = flag.observation;
  const { start, end } = flag.observation.range;

  if (value === "none" && flag.winner === "period") {
    const lineEnd = lineEndFrom(source, end);
    const at = skipClosingMarks(source, end, lineEnd);
    if (at === undefined) return undefined;
    if (!onlyBlanks(source, at, lineEnd)) return undefined;
    // Two or more trailing spaces make a hard break.
    if (lineEnd - 2 >= at && source.startsWith("  ", lineEnd - 2)) {
      return undefined;
    }
    const last = lastTextIndex(source, start, end);
    if (last === undefined) return undefined;
    if (SENTENCE_ENDINGS.has(source[last] ?? "")) return undefined;
    return [edit(flag, at, at, ".")];
  }

  if (value === "period" && flag.winner === "none") {
    const last = lastTextIndex(source, start, end);
    if (last === undefined || source[last] !== ".") return undefined;
    if (last > start && source[last - 1] === ".") return undefined;
    return [edit(flag, last, last + 1, "")];
  }
  return undefined;
}

const HEADING_MARKS: Readonly<Record<string, string>> = {
  period: ".",
  colon: ":",
};

function headingEndPunctEdits(
  flag: CheckFlag,
  source: string,
): readonly FixEdit[] | undefined {
  const { value } = flag.observation;
  const { start, end } = flag.observation.range;
  const { winner } = flag;
  if (value === winner) return undefined;
  const winnerMark = winner === "none" ? "" : HEADING_MARKS[winner];
  const valueMark = value === "none" ? "" : HEADING_MARKS[value];
  if (winnerMark === undefined || valueMark === undefined) return undefined;

  if (value === "none") {
    const lineEnd = lineEndFrom(source, end);
    const at = skipClosingMarks(source, end, lineEnd);
    if (at === undefined || !onlyBlanks(source, at, lineEnd)) return undefined;
    // Emphasis marks inside the range count as part of the text.
    const last = lastTextIndex(source, start, end);
    if (last === undefined) return undefined;
    if (SENTENCE_ENDINGS.has(source[last] ?? "")) return undefined;
    return [edit(flag, at, at, winnerMark)];
  }

  // Closing emphasis marks inside the range come after the punctuation.
  let last = end - 1;
  while (last >= start && (source[last] === "*" || source[last] === "_")) {
    last -= 1;
  }
  if (last < start || source[last] !== valueMark) return undefined;
  if (valueMark === "." && last > start && source[last - 1] === ".") {
    return undefined;
  }
  return [edit(flag, last, last + 1, winnerMark)];
}

const UI_FORMATS = new Set(["bold", "quotes", "code"]);

/** What a label is wrapped in: the opening and closing mark. */
interface LabelMarks {
  readonly openIndex: number;
  readonly openLength: number;
  readonly closeIndex: number;
  readonly closeLength: number;
  readonly label: string;
}

function findBoldMarks(
  source: string,
  range: SourceRange,
): LabelMarks | undefined {
  const closeIndex = range.end - 2;
  if (closeIndex <= range.start) return undefined;
  const mark = source.slice(closeIndex, range.end);
  if (mark !== "**" && mark !== "__") return undefined;
  const found = source.slice(range.start, closeIndex).lastIndexOf(mark);
  const openIndex = found + range.start;
  if (found <= 0) return undefined;
  return {
    openIndex,
    openLength: 2,
    closeIndex,
    closeLength: 2,
    label: source.slice(openIndex + 2, closeIndex),
  };
}

function isAlphanumeric(char: string | undefined): boolean {
  return char !== undefined && /^[\p{L}\p{N}]$/u.test(char);
}

function findQuoteMarks(
  source: string,
  range: SourceRange,
): LabelMarks | undefined {
  const closeIndex = range.end - 1;
  const close = source[closeIndex];
  let openers: readonly string[];
  if (close === '"' || close === CURLY_DOUBLE_CLOSE) {
    openers = ['"', CURLY_DOUBLE_OPEN];
  } else if (close === "'" || close === CURLY_SINGLE_CLOSE) {
    openers = ["'", CURLY_SINGLE_OPEN];
  } else {
    return undefined;
  }
  let openIndex = -1;
  for (let i = closeIndex - 1; i > range.start; i -= 1) {
    if (openers.includes(source[i] ?? "")) {
      // An apostrophe inside a word ("don't") is not an opening quote.
      if (isAlphanumeric(source[i - 1])) return undefined;
      openIndex = i;
      break;
    }
  }
  if (openIndex === -1) return undefined;
  return {
    openIndex,
    openLength: 1,
    closeIndex,
    closeLength: 1,
    label: source.slice(openIndex + 1, closeIndex),
  };
}

function findCodeMarks(
  source: string,
  range: SourceRange,
): LabelMarks | undefined {
  let closeStart = range.end;
  while (closeStart > range.start && source[closeStart - 1] === "`") {
    closeStart -= 1;
  }
  const length = range.end - closeStart;
  if (length === 0) return undefined;
  // The last run of the same length before the closing one.
  let openIndex = -1;
  let i = range.start;
  while (i < closeStart) {
    if (source[i] !== "`") {
      i += 1;
      continue;
    }
    let runEnd = i;
    while (runEnd < closeStart && source[runEnd] === "`") runEnd += 1;
    if (runEnd - i === length && i > range.start) openIndex = i;
    i = runEnd;
  }
  if (openIndex === -1) return undefined;
  return {
    openIndex,
    openLength: length,
    closeIndex: closeStart,
    closeLength: length,
    label: source.slice(openIndex + length, closeStart),
  };
}

function uiFormatEdits(
  flag: CheckFlag,
  source: string,
): readonly FixEdit[] | undefined {
  const { value } = flag.observation;
  const range = flag.observation.range;
  const { winner } = flag;
  if (value === winner || !UI_FORMATS.has(value) || !UI_FORMATS.has(winner)) {
    return undefined;
  }
  let marks: LabelMarks | undefined;
  if (value === "bold") marks = findBoldMarks(source, range);
  else if (value === "quotes") marks = findQuoteMarks(source, range);
  else marks = findCodeMarks(source, range);
  if (marks === undefined || marks.label === "") return undefined;
  if (marks.label.includes("\n") || marks.label.includes("\r")) {
    return undefined;
  }

  // The marks must stand alone: a longer run of the same character means
  // the range does not hold the whole label.
  const before = source[marks.openIndex - 1];
  const after = source[range.end];
  if (value === "bold" && (before === "*" || before === "_")) return undefined;
  if (value === "bold" && (after === "*" || after === "_")) return undefined;
  if (value === "code" && after === "`") return undefined;

  let open: string;
  let close: string;
  let forbidden: string;
  if (winner === "bold") {
    open = "**";
    close = "**";
    forbidden = "*";
  } else if (winner === "quotes") {
    open = '"';
    close = '"';
    forbidden = '"';
  } else {
    open = "`";
    close = "`";
    forbidden = "`";
  }
  if (marks.label.includes(forbidden)) return undefined;
  if (
    winner === "bold" &&
    (isBlank(marks.label[0]) || isBlank(marks.label.at(-1)))
  ) {
    return undefined;
  }
  return [
    edit(flag, marks.openIndex, marks.openIndex + marks.openLength, open),
    edit(flag, marks.closeIndex, marks.closeIndex + marks.closeLength, close),
  ];
}

function isAsciiLetters(text: string): boolean {
  if (text === "") return false;
  for (const char of text) {
    const upper = char >= "A" && char <= "Z";
    const lower = char >= "a" && char <= "z";
    if (!upper && !lower) return false;
  }
  return true;
}

function titleCased(word: string): string {
  return word.slice(0, 1).toUpperCase() + word.slice(1).toLowerCase();
}

function noteLabelEdits(
  flag: CheckFlag,
  source: string,
): readonly FixEdit[] | undefined {
  const { value } = flag.observation;
  const { start, end } = flag.observation.range;
  const { winner } = flag;
  const formats = ["title-case-colon", "upper-case-colon", "title-case"];
  if (
    value === winner ||
    !formats.includes(value) ||
    !formats.includes(winner)
  ) {
    return undefined;
  }

  const mark = source.slice(start, start + 2);
  if ((mark !== "**" && mark !== "__") || source.slice(end - 2, end) !== mark) {
    return undefined;
  }
  let inner = source.slice(start + 2, end - 2);
  const colonInside = inner.endsWith(":");
  if (colonInside) inner = inner.slice(0, -1);
  const colonOutside = source[end] === ":";
  const hasColon = colonInside || colonOutside;
  if (!isAsciiLetters(inner)) return undefined;

  // The page must look the way the check said it did.
  const wasUpper = inner === inner.toUpperCase();
  const wasTitle = inner === titleCased(inner);
  if (value === "upper-case-colon" && !(wasUpper && hasColon)) return undefined;
  if (value === "title-case-colon" && !(wasTitle && hasColon)) return undefined;
  if (value === "title-case" && !(wasTitle && !hasColon)) return undefined;

  const wantUpper = winner === "upper-case-colon";
  const wantColon = winner !== "title-case";
  const word = wantUpper ? inner.toUpperCase() : titleCased(inner);
  const wordStart = start + 2;
  const wordEnd = wordStart + inner.length;

  const edits: FixEdit[] = [];
  if (!hasColon && wantColon) {
    edits.push(edit(flag, wordStart, wordEnd, `${word}:`));
    return edits;
  }
  if (word !== inner) edits.push(edit(flag, wordStart, wordEnd, word));
  if (hasColon && !wantColon) {
    if (colonInside) edits.push(edit(flag, wordEnd, wordEnd + 1, ""));
    else edits.push(edit(flag, end, end + 1, ""));
  }
  return edits;
}

/**
 * Fixes for `procedure.step-end-punct`, `heading.end-punct`, `ui.format` and
 * `admonition.label-format` flags; undefined for any other check, or when
 * the flag can't be fixed safely. Same contract as flagFixEdits.
 */
export function markFixEdits(
  flag: CheckFlag,
  source: string,
): readonly FixEdit[] | undefined {
  const { dimension, range } = flag.observation;
  if (!isUsableRange(range, source.length)) return undefined;
  let edits: readonly FixEdit[] | undefined;
  if (dimension === "procedure.step-end-punct") {
    edits = stepEndPunctEdits(flag, source);
  } else if (dimension === "heading.end-punct") {
    edits = headingEndPunctEdits(flag, source);
  } else if (dimension === "ui.format") {
    edits = uiFormatEdits(flag, source);
  } else if (dimension === "admonition.label-format") {
    edits = noteLabelEdits(flag, source);
  }
  return edits === undefined || edits.length === 0 ? undefined : edits;
}
