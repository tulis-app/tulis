import type { CodeBlock } from "./find-code-blocks.js";
import { languageGroup } from "./language-groups.js";

// Plain character checks only: no regular expression ever runs on doc text.

// Writers' editors often turn the apostrophe in "you'll see" into this one.
const CURLY_APOSTROPHE = String.fromCodePoint(0x2019);

const OUTPUT_WORDS: readonly string[] = [
  "output",
  "outputs",
  "result",
  "results",
  "response",
  "prints",
  "printed",
  "displays",
  "error",
  "errors",
  "you should see",
  "you will see",
  "you'll see",
];

const SEE_PHRASES: readonly string[] = [
  "you should see",
  "you will see",
  "you'll see",
];

const ERROR_WORDS: readonly string[] = [
  "error",
  "Error",
  "ERROR",
  "fatal",
  "FATAL",
  "Traceback",
  "Exception",
];

function isDigit(code: number): boolean {
  return code >= 48 && code <= 57;
}

function isUpper(code: number): boolean {
  return code >= 65 && code <= 90;
}

function isLetter(code: number): boolean {
  return isUpper(code) || (code >= 97 && code <= 122);
}

function isLetterOrDigit(code: number): boolean {
  return isLetter(code) || isDigit(code);
}

function isSpaceCode(code: number): boolean {
  return (
    code === 32 ||
    code === 9 ||
    code === 13 ||
    code === 10 ||
    code === 11 ||
    code === 12
  );
}

interface Line {
  /** Offset of the first non-space character. */
  readonly start: number;
  /** Offset just after the last non-space character. */
  readonly end: number;
  /** Offset where the next line starts, or -1 when there is none. */
  readonly next: number;
}

/** The next line from `from` that is not blank, trimmed by offsets. No copying. */
function nextLine(value: string, from: number): Line | undefined {
  let lineStart = from;
  while (lineStart <= value.length) {
    const newline = value.indexOf("\n", lineStart);
    const lineEnd = newline === -1 ? value.length : newline;
    let start = lineStart;
    let end = lineEnd;
    while (start < end && isSpaceCode(value.charCodeAt(start))) start += 1;
    while (end > start && isSpaceCode(value.charCodeAt(end - 1))) end -= 1;
    if (start < end) {
      return { start, end, next: newline === -1 ? -1 : newline + 1 };
    }
    if (newline === -1) return undefined;
    lineStart = newline + 1;
  }
  return undefined;
}

function isWholeWordAt(text: string, at: number, length: number): boolean {
  const before = at === 0 ? 0 : text.charCodeAt(at - 1);
  const after = text.charCodeAt(at + length);
  return (
    (at === 0 || !isLetterOrDigit(before)) &&
    (at + length >= text.length || !isLetterOrDigit(after))
  );
}

function hasWholePhrase(text: string, phrase: string): boolean {
  let from = 0;
  for (;;) {
    const at = text.indexOf(phrase, from);
    if (at === -1) return false;
    if (isWholeWordAt(text, at, phrase.length)) return true;
    from = at + 1;
  }
}

/** Rule 2: the lead-in line names output. `lastLine` is at most 300 characters. */
function leadInNamesOutput(lastLine: string): boolean {
  const text = lastLine.toLowerCase().replaceAll(CURLY_APOSTROPHE, "'");
  const colon = text.endsWith(":");
  if (colon) {
    for (const word of OUTPUT_WORDS) {
      if (hasWholePhrase(text, word)) return true;
    }
  }
  if (colon || text.endsWith(".")) {
    for (const phrase of SEE_PHRASES) {
      if (text.includes(phrase)) return true;
    }
  }
  return false;
}

function isHeaderWordChar(code: number): boolean {
  return (
    isUpper(code) ||
    isDigit(code) ||
    code === 95 || // _
    code === 45 || // -
    code === 40 || // (
    code === 41 // )
  );
}

/** Rule 3: two or more column names separated by two or more spaces. */
function isTableHeader(value: string, line: Line): boolean {
  let i = line.start;
  let columns = 0;
  while (i < line.end) {
    // One column: words joined by single spaces.
    for (;;) {
      if (!isUpper(value.charCodeAt(i))) return false;
      i += 1;
      while (i < line.end && isHeaderWordChar(value.charCodeAt(i))) i += 1;
      if (i >= line.end || value.charCodeAt(i) !== 32) break;
      if (value.charCodeAt(i + 1) === 32) break;
      i += 1;
    }
    columns += 1;
    if (i >= line.end) break;
    if (value.charCodeAt(i) !== 32) return false;
    while (i < line.end && value.charCodeAt(i) === 32) i += 1;
  }
  return columns >= 2;
}

/** One `Key:   value` line: a capital, letters and spaces, a colon, two or more spaces, then text. */
function isKeyValueLine(value: string, line: Line): boolean {
  let i = line.start;
  if (!isUpper(value.charCodeAt(i))) return false;
  i += 1;
  while (
    i < line.end &&
    (isLetter(value.charCodeAt(i)) || value.charCodeAt(i) === 32)
  ) {
    i += 1;
  }
  if (i >= line.end || value.charCodeAt(i) !== 58) return false;
  i += 1;
  let spaces = 0;
  while (i < line.end && value.charCodeAt(i) === 32) {
    spaces += 1;
    i += 1;
  }
  return spaces >= 2 && i < line.end;
}

function digitsAt(value: string, at: number, count: number): boolean {
  for (let i = 0; i < count; i += 1) {
    if (!isDigit(value.charCodeAt(at + i))) return false;
  }
  return true;
}

/** HH:MM at `at`. */
function hourMinuteAt(value: string, at: number): boolean {
  return (
    digitsAt(value, at, 2) &&
    value.charCodeAt(at + 2) === 58 &&
    digitsAt(value, at + 3, 2)
  );
}

function timeStampAt(value: string, at: number): boolean {
  // YYYY-MM-DD, then T or a space, then HH:MM
  if (
    digitsAt(value, at, 4) &&
    value.charCodeAt(at + 4) === 45 &&
    digitsAt(value, at + 5, 2) &&
    value.charCodeAt(at + 7) === 45 &&
    digitsAt(value, at + 8, 2) &&
    (value.charCodeAt(at + 10) === 84 || value.charCodeAt(at + 10) === 32) &&
    hourMinuteAt(value, at + 11)
  ) {
    return true;
  }
  // HH:MM:SS
  return (
    hourMinuteAt(value, at) &&
    value.charCodeAt(at + 5) === 58 &&
    digitsAt(value, at + 6, 2)
  );
}

/** Rule 5: a time stamp, or a log level letter with four digits and HH:MM. */
function startsWithLogStamp(value: string, line: Line): boolean {
  const first = value.charCodeAt(line.start);
  const afterBracket = first === 91 ? line.start + 1 : line.start;
  if (timeStampAt(value, afterBracket)) return true;
  // I, W, E or F, four digits, a space, HH:MM
  return (
    (first === 73 || first === 87 || first === 69 || first === 70) &&
    digitsAt(value, line.start + 1, 4) &&
    value.charCodeAt(line.start + 5) === 32 &&
    hourMinuteAt(value, line.start + 6)
  );
}

/** Rule 6: the line starts with one of the error words, as a whole word. */
function startsWithErrorWord(value: string, line: Line): boolean {
  for (const word of ERROR_WORDS) {
    if (
      value.startsWith(word, line.start) &&
      line.start + word.length <= line.end &&
      (line.start + word.length === line.end ||
        !isLetterOrDigit(value.charCodeAt(line.start + word.length)))
    ) {
      return true;
    }
  }
  return false;
}

/**
 * Rule 7 on its own: a `$` command line followed later by an output line.
 * Blank lines, `#` lines and `\` continuation lines are skipped. One pass.
 */
export function mixesCommandsAndOutput(value: string): boolean {
  let sawCommand = false;
  let continues = false;
  let lineStart = 0;
  while (lineStart <= value.length) {
    const newline = value.indexOf("\n", lineStart);
    const lineEnd = newline === -1 ? value.length : newline;
    let start = lineStart;
    let end = lineEnd;
    if (end > start && value.charCodeAt(end - 1) === 13) end -= 1;
    while (start < end && (value[start] === " " || value[start] === "\t")) {
      start += 1;
    }
    let blank = true;
    for (let i = start; i < end; i += 1) {
      if (!isSpaceCode(value.charCodeAt(i))) {
        blank = false;
        break;
      }
    }
    if (blank) {
      continues = false;
    } else {
      const continuation: boolean = continues;
      const comment: boolean = !continuation && value.charCodeAt(start) === 35;
      // A shell comment never continues, even when it ends with a backslash.
      continues = !comment && value.charCodeAt(end - 1) === 92;
      if (!continuation && !comment) {
        if (isCommandLine(value, start, end)) {
          sawCommand = true;
        } else if (sawCommand) {
          return true;
        }
      }
    }
    if (newline === -1) break;
    lineStart = newline + 1;
  }
  return false;
}

/** A line (after leading spaces and tabs) that starts with `$ ` or is just `$`. */
function isCommandLine(value: string, start: number, end: number): boolean {
  if (value.charCodeAt(start) !== 36) return false;
  if (end - start === 1) return true;
  return value.charCodeAt(start + 1) === 32;
}

/** True when the block looks like command output (the seven-part rule). */
export function isOutputBlock(block: CodeBlock): boolean {
  const before = block.before;
  // 1. Follows a shell block.
  if (
    before?.kind === "code" &&
    before.lang !== undefined &&
    languageGroup(before.lang) === "shell" &&
    (block.lang === undefined || languageGroup(block.lang) !== "shell")
  ) {
    return true;
  }
  // 2. The lead-in names output.
  if (before?.kind === "text" && leadInNamesOutput(before.lastLine)) {
    return true;
  }
  const value = block.value;
  const first = nextLine(value, 0);
  if (first !== undefined) {
    // 3. Table header.
    if (isTableHeader(value, first)) return true;
    // 4. Two `Key:   value` lines.
    if (isKeyValueLine(value, first) && first.next !== -1) {
      const second = nextLine(value, first.next);
      if (second !== undefined && isKeyValueLine(value, second)) return true;
    }
    // 5. Log line.
    if (startsWithLogStamp(value, first)) return true;
    // 6. Error line.
    if (startsWithErrorWord(value, first)) return true;
  }
  // 7. Commands mixed with output.
  return mixesCommandsAndOutput(value);
}
