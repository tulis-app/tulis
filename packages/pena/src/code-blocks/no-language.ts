import type { BlockBefore, CodeBlock } from "./find-code-blocks.js";

// Plain character checks only: no regular expression ever runs on doc text,
// so no rule can backtrack. Every rule reads the block a fixed number of times.

/** Longer blocks stay in the check: the rules are made for short snippets. */
const MAX_VALUE_LENGTH = 20_000;

const ELLIPSIS = String.fromCodePoint(0x2026);
const CURLY_APOSTROPHE = String.fromCodePoint(0x2019);

const MIN_SENTENCE_WORDS = 8;
const MAX_SENTENCE_SYMBOLS = 2;
const CODE_SYMBOLS = "{}[]<>=$;|\\#*/~^@&+";
const CODE_LINE_STARTS = "-*$>#{[<";

const STATUS_WORDS: ReadonlySet<string> = new Set([
  "created",
  "configured",
  "deleted",
  "unchanged",
  "patched",
  "labeled",
  "annotated",
  "scaled",
  "exposed",
  "replaced",
  "serverside-applied",
  "condition met",
  "cordoned",
  "drained",
  "evicted",
  "tainted",
  "untainted",
  "restarted",
  "rolled back",
]);

const HL7_SEGMENTS: readonly string[] = [
  "MSH",
  "PID",
  "PV1",
  "OBR",
  "OBX",
  "ORC",
  "EVN",
  "NK1",
  "AL1",
  "DG1",
  "SCH",
  "MSA",
];

const ERROR_PHRASES: readonly string[] = [
  "is forbidden",
  "is invalid",
  "already exists",
  "was refused",
  "permission denied",
  "access denied",
];

const COMMAND_WORDS: readonly string[] = [
  "kubectl",
  "curl",
  "dbt",
  "helm",
  "docker",
  "git",
  "npm",
  "npx",
  "pnpm",
  "yarn",
  "terraform",
  "aws",
  "az",
  "gcloud",
  "grafana-cli",
  "go",
  "python",
  "python3",
  "pip",
  "make",
];

function isDigit(code: number): boolean {
  return code >= 48 && code <= 57;
}

function isLetter(code: number): boolean {
  return (code >= 65 && code <= 90) || (code >= 97 && code <= 122);
}

/** A letter, a digit or an underscore. */
function isIdentChar(code: number): boolean {
  return isLetter(code) || isDigit(code) || code === 95;
}

/** Non-blank lines, each trimmed. */
function contentLines(value: string): string[] {
  const lines: string[] = [];
  for (const raw of value.split("\n")) {
    const line = raw.trim();
    if (line !== "") lines.push(line);
  }
  return lines;
}

/** Whether `phrase` is in `text` with no letter, digit or underscore on either side. */
function hasWholePhrase(text: string, phrase: string): boolean {
  let from = 0;
  for (;;) {
    const at = text.indexOf(phrase, from);
    if (at === -1) return false;
    const end = at + phrase.length;
    if (
      (at === 0 || !isIdentChar(text.charCodeAt(at - 1))) &&
      (end >= text.length || !isIdentChar(text.charCodeAt(end)))
    ) {
      return true;
    }
    from = at + 1;
  }
}

// Rule 1: a folder tree or a diagram drawn with box characters.

function hasBoxDrawing(line: string): boolean {
  for (let i = 0; i < line.length; i += 1) {
    const code = line.charCodeAt(i);
    if (code >= 0x2500 && code <= 0x257f) return true;
  }
  return false;
}

function isTreeOrDiagram(lines: readonly string[]): boolean {
  let drawn = 0;
  for (const line of lines) {
    if (hasBoxDrawing(line)) drawn += 1;
  }
  return drawn * 3 >= lines.length;
}

// Rule 2: plain sentences.

function isPlaceholderChar(code: number): boolean {
  return isIdentChar(code) || code === 32 || code === 45;
}

/**
 * Replaces each `<name>` with `x`. A scan from a `<` stops at the next `<`
 * (it is not a name character), so the total work is one pass.
 */
function replacePlaceholders(text: string): string {
  let result = "";
  let copiedTo = 0;
  let i = 0;
  while (i < text.length) {
    if (text.charCodeAt(i) !== 60) {
      i += 1;
      continue;
    }
    let j = i + 1;
    while (j < text.length && isPlaceholderChar(text.charCodeAt(j))) j += 1;
    if (j > i + 1 && text.charCodeAt(j) === 62) {
      result += text.slice(copiedTo, i) + "x";
      copiedTo = j + 1;
      i = j + 1;
    } else {
      i += 1;
    }
  }
  return result + text.slice(copiedTo);
}

function isWordChar(char: string): boolean {
  return char === "'" || char === CURLY_APOSTROPHE || char === "-";
}

function hasEnoughWords(text: string): boolean {
  let words = 0;
  let i = 0;
  while (i < text.length) {
    if (!isLetter(text.charCodeAt(i))) {
      i += 1;
      continue;
    }
    i += 1;
    while (
      i < text.length &&
      (isLetter(text.charCodeAt(i)) || isWordChar(text.charAt(i)))
    ) {
      i += 1;
    }
    words += 1;
    if (words >= MIN_SENTENCE_WORDS) return true;
  }
  return false;
}

function endsLikeSentence(text: string): boolean {
  return text.endsWith(".") || text.endsWith("?") || text.endsWith("!");
}

function hasFewSymbols(text: string): boolean {
  let symbols = 0;
  for (let i = 0; i < text.length; i += 1) {
    if (CODE_SYMBOLS.includes(text.charAt(i))) {
      symbols += 1;
      if (symbols > MAX_SENTENCE_SYMBOLS) return false;
    }
  }
  return true;
}

/** A line like `key: value` or `key:`. */
function isKeyLine(line: string): boolean {
  let i = 0;
  while (i < line.length) {
    const code = line.charCodeAt(i);
    if (!(isIdentChar(code) || code === 46 || code === 45)) break;
    i += 1;
  }
  if (i === 0 || line.charCodeAt(i) !== 58) return false;
  return i + 1 === line.length || line.charCodeAt(i + 1) === 32;
}

function looksLikeCodeLines(text: string): boolean {
  let keyLines = 0;
  for (const line of contentLines(text)) {
    if (CODE_LINE_STARTS.includes(line.charAt(0))) return true;
    if (isKeyLine(line)) {
      keyLines += 1;
      if (keyLines > 1) return true;
    }
  }
  return false;
}

/** A letter, digit or underscore directly followed by `(`, or a `::`. */
function hasCallOrScope(text: string): boolean {
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (code === 40 && i > 0 && isIdentChar(text.charCodeAt(i - 1))) {
      return true;
    }
    if (code === 58 && text.charCodeAt(i + 1) === 58) return true;
  }
  return false;
}

/** A method call such as `.find_by(` or `.valid?` after a name, `)` or `]`. */
function hasMethodCall(text: string): boolean {
  for (let i = 1; i < text.length; i += 1) {
    if (text.charCodeAt(i) !== 46) continue;
    const previous = text.charCodeAt(i - 1);
    if (!(isIdentChar(previous) || previous === 41 || previous === 93)) {
      continue;
    }
    let j = i + 1;
    while (j < text.length && isIdentChar(text.charCodeAt(j))) j += 1;
    const next = text.charCodeAt(j);
    if (j > i + 1 && (next === 40 || next === 63)) return true;
  }
  return false;
}

function isPlainSentences(value: string): boolean {
  const text = replacePlaceholders(value.trim());
  return (
    endsLikeSentence(text) &&
    hasEnoughWords(text) &&
    hasFewSymbols(text) &&
    !looksLikeCodeLines(text) &&
    !hasCallOrScope(text) &&
    !hasMethodCall(text)
  );
}

// Rule 3: kubectl status lines.

function nameRunEnd(line: string, from: number): number {
  let i = from;
  while (i < line.length) {
    const code = line.charCodeAt(i);
    if (!(isIdentChar(code) || code === 46 || code === 45)) break;
    i += 1;
  }
  return i;
}

/** `name` or `kind/name`, an optional `"quoted name"`, then a status word. */
function isStatusLine(line: string): boolean {
  let i = nameRunEnd(line, 0);
  if (i === 0) return false;
  if (line.charCodeAt(i) === 47) {
    const afterSlash = i + 1;
    i = nameRunEnd(line, afterSlash);
    if (i === afterSlash) return false;
  }
  if (line.charCodeAt(i) !== 32) return false;
  i += 1;
  if (line.charCodeAt(i) === 34) {
    const close = line.indexOf('"', i + 1);
    if (close === -1 || line.charCodeAt(close + 1) !== 32) return false;
    i = close + 2;
  }
  return STATUS_WORDS.has(line.slice(i));
}

function isKubectlStatus(lines: readonly string[]): boolean {
  return lines.every(isStatusLine);
}

// Rule 4: lowercase host names.

function isHostPartChar(code: number): boolean {
  return (code >= 97 && code <= 122) || isDigit(code) || code === 45;
}

function isHostLine(line: string): boolean {
  let host = line;
  const colon = host.lastIndexOf(":");
  if (colon !== -1) {
    const port = host.slice(colon + 1);
    if (port === "") return false;
    for (let i = 0; i < port.length; i += 1) {
      if (!isDigit(port.charCodeAt(i))) return false;
    }
    host = host.slice(0, colon);
  }
  if (host.endsWith(".")) host = host.slice(0, -1);
  const parts = host.split(".");
  if (parts.length < 3) return false;
  for (const part of parts) {
    if (part === "") return false;
    for (let i = 0; i < part.length; i += 1) {
      if (!isHostPartChar(part.charCodeAt(i))) return false;
    }
  }
  return true;
}

function isHostList(lines: readonly string[]): boolean {
  return lines.length >= 2 && lines.every(isHostLine);
}

// Rule 5: metric lines.

/** The end of a metric name (it holds an underscore), or -1. */
function metricNameEnd(line: string): number {
  const first = line.charCodeAt(0);
  if (!(isLetter(first) || first === 58)) return -1;
  let underscore = false;
  let i = 1;
  while (i < line.length) {
    const code = line.charCodeAt(i);
    if (!(isIdentChar(code) || code === 58)) break;
    if (code === 95) underscore = true;
    i += 1;
  }
  return underscore ? i : -1;
}

function isNumberChar(code: number): boolean {
  return (
    isDigit(code) ||
    code === 46 ||
    code === 101 ||
    code === 69 ||
    code === 43 ||
    code === 45
  );
}

/** Up to two numbers, each after spaces, and nothing else. */
function isNumberTail(tail: string): boolean {
  let i = 0;
  let numbers = 0;
  while (i < tail.length) {
    const spacesStart = i;
    while (i < tail.length && tail.charCodeAt(i) === 32) i += 1;
    if (i === spacesStart) return false;
    const numberStart = i;
    while (i < tail.length && isNumberChar(tail.charCodeAt(i))) i += 1;
    if (i === numberStart) return false;
    numbers += 1;
    if (numbers > 2) return false;
  }
  return true;
}

function isMetricLine(line: string): boolean {
  let i = metricNameEnd(line);
  if (i === -1) return false;
  while (line.charCodeAt(i) === 32) i += 1;
  if (line.charCodeAt(i) !== 123) return false;
  const close = line.indexOf("}", i + 1);
  if (close === -1) return false;
  for (let j = i + 1; j < close; j += 1) {
    const code = line.charCodeAt(j);
    if (code === 40 || code === 41) return false;
  }
  return isNumberTail(line.slice(close + 1));
}

function isMetricList(lines: readonly string[]): boolean {
  return lines.length >= 2 && lines.every(isMetricLine);
}

// Rule 6: only numbers.

function isNumberLine(line: string): boolean {
  for (let i = 0; i < line.length; i += 1) {
    const code = line.charCodeAt(i);
    if (!(
      isDigit(code) ||
      code === 43 ||
      code === 45 ||
      code === 46 ||
      code === 44 ||
      code === 32
    )) {
      return false;
    }
  }
  return true;
}

function isOnlyNumbers(lines: readonly string[]): boolean {
  return lines.every(isNumberLine);
}

// Rule 7: HL7 messages.

function isHl7Message(first: string): boolean {
  for (const segment of HL7_SEGMENTS) {
    if (!first.startsWith(segment)) continue;
    const next = first.charAt(segment.length);
    if (next === "|" || next === "^" || next === " " || next === ELLIPSIS) {
      return true;
    }
  }
  return false;
}

// Rule 8: an error message.

function isErrorMessage(first: string): boolean {
  const lower = first.toLowerCase();
  if (!ERROR_PHRASES.some((phrase) => hasWholePhrase(lower, phrase))) {
    return false;
  }
  return !hasCallOrScope(first);
}

// Rule 9: output right after a command.

function startsWithCommand(onlyLine: string): boolean {
  const line = onlyLine.startsWith("$ ") ? onlyLine.slice(2) : onlyLine;
  for (const word of COMMAND_WORDS) {
    if (!line.startsWith(word)) continue;
    if (line.length === word.length || line.charAt(word.length) === " ") {
      return true;
    }
  }
  return false;
}

function followsBareCommand(before: BlockBefore | undefined): boolean {
  return (
    before?.kind === "code" &&
    before.lang === undefined &&
    before.onlyLine !== undefined &&
    startsWithCommand(before.onlyLine)
  );
}

/**
 * True when the block has no language to name: a tree, plain sentences,
 * status lines, host names, metric lines, numbers, an HL7 message, an error
 * message, or output right after a command.
 */
export function hasNoLanguage(block: CodeBlock): boolean {
  const value = block.value;
  if (value.length > MAX_VALUE_LENGTH) return false;
  const lines = contentLines(value);
  const first = lines[0];
  if (first === undefined) return false;
  return (
    isTreeOrDiagram(lines) ||
    isPlainSentences(value) ||
    isKubectlStatus(lines) ||
    isHostList(lines) ||
    isMetricList(lines) ||
    isOnlyNumbers(lines) ||
    isHl7Message(first) ||
    isErrorMessage(first) ||
    followsBareCommand(block.before)
  );
}
