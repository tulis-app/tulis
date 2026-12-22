import type { CheckFlag } from "../checker/check-model.js";
import type { SourceRange } from "../markdown/ignored-ranges.js";
import type { FixEdit } from "./fix-model.js";
import { isUsableRange } from "./source-range.js";

const LANG_NAME_PREFIX = "code.lang-name.";

/** One line of a code block, without its line ending or container prefix. */
interface BlockLine {
  /** Where the line's own text starts (after the container's indentation). */
  readonly start: number;
  readonly end: number;
}

interface Block {
  readonly start: number;
  readonly lines: readonly BlockLine[];
}

type FenceChar = "`" | "~";

interface OpeningFence {
  readonly char: FenceChar;
  readonly length: number;
  /** Offset just after the run of fence characters. */
  readonly after: number;
}

interface ClosingFence {
  readonly start: number;
  readonly length: number;
}

function isBlank(char: string | undefined): boolean {
  return char === " " || char === "\t";
}

/** The offset of the first character from `from` that is not a space or tab. */
function skipBlanks(source: string, from: number, end: number): number {
  let i = from;
  while (i < end && isBlank(source[i])) i += 1;
  return i;
}

function fenceCharOf(char: string | undefined): FenceChar | undefined {
  return char === "`" || char === "~" ? char : undefined;
}

/**
 * Splits the block into lines. Every later line must start with spaces up to
 * the block's column (the container's indentation); a blank line may be
 * shorter. Anything else (a block quote's `>`, a line indented less than the
 * fence) gives undefined.
 */
function readBlock(source: string, range: SourceRange): Block | undefined {
  const lineBegin =
    range.start === 0 ? 0 : source.lastIndexOf("\n", range.start - 1) + 1;
  const column = range.start - lineBegin;
  for (let i = lineBegin; i < range.start; i += 1) {
    if (source[i] === "\t") return undefined;
  }

  const lines: BlockLine[] = [];
  let lineStart = range.start;
  for (;;) {
    const newline = source.indexOf("\n", lineStart);
    const hasMore = newline !== -1 && newline < range.end;
    let end = hasMore ? newline : range.end;
    if (end > lineStart && source[end - 1] === "\r") end -= 1;

    let start = lineStart;
    if (lines.length > 0) {
      start = lineStart + column;
      for (let k = lineStart; k < lineStart + column; k += 1) {
        if (k >= end) {
          start = end;
          break;
        }
        if (source[k] !== " ") return undefined;
      }
    }
    lines.push({ start, end });

    if (!hasMore) break;
    lineStart = newline + 1;
  }

  return { start: range.start, lines };
}

function openingFence(source: string, block: Block): OpeningFence | undefined {
  const first = block.lines[0];
  if (first === undefined) return undefined;
  const char = fenceCharOf(source[first.start]);
  if (char === undefined) return undefined;
  let i = first.start;
  while (i < first.end && source[i] === char) i += 1;
  const length = i - first.start;
  return length < 3 ? undefined : { char, length, after: i };
}

/** The closing fence on the block's last line, or undefined when unclosed. */
function closingFence(
  source: string,
  block: Block,
  open: OpeningFence,
): ClosingFence | undefined {
  if (block.lines.length < 2) return undefined;
  const last = block.lines[block.lines.length - 1];
  if (last === undefined) return undefined;
  let i = last.start;
  let spaces = 0;
  while (i < last.end && spaces < 3 && source[i] === " ") {
    i += 1;
    spaces += 1;
  }
  const start = i;
  while (i < last.end && source[i] === open.char) i += 1;
  const length = i - start;
  if (length < open.length) return undefined;
  while (i < last.end) {
    if (!isBlank(source[i])) return undefined;
    i += 1;
  }
  return { start, length };
}

/** The lines between the fences (fenced block) or all lines (indented, for the prompt fix). */
function contentLines(
  source: string,
  block: Block,
): readonly BlockLine[] | undefined {
  const first = block.lines[0];
  if (first === undefined) return undefined;
  const firstChar = source[first.start];
  if (isBlank(firstChar)) return block.lines;
  const open = openingFence(source, block);
  if (open === undefined) return undefined;
  const hasCloser = closingFence(source, block, open) !== undefined;
  return block.lines.slice(1, hasCloser ? -1 : undefined);
}

/** ASCII letters lower-cased; every other character as it is. */
function asciiLower(text: string): string {
  let out = "";
  for (const char of text) {
    out += char >= "A" && char <= "Z" ? char.toLowerCase() : char;
  }
  return out;
}

function isSafeLanguageName(name: string): boolean {
  if (name === "") return false;
  for (const char of name) {
    const code = char.codePointAt(0) ?? 0;
    if (code <= 0x20 || code === 0x7f || char === "`") return false;
  }
  return true;
}

function langNameEdits(
  flag: CheckFlag,
  source: string,
): readonly FixEdit[] | undefined {
  const { range, value, dimension } = flag.observation;
  if (!isSafeLanguageName(flag.winner)) return undefined;
  const first = source.indexOf("\n", range.start);
  let lineEnd = first === -1 || first >= range.end ? range.end : first;
  if (lineEnd > range.start && source[lineEnd - 1] === "\r") lineEnd -= 1;

  const char = fenceCharOf(source[range.start]);
  if (char === undefined) return undefined;
  let i = range.start;
  while (i < lineEnd && source[i] === char) i += 1;
  if (i - range.start < 3) return undefined;

  const wordStart = skipBlanks(source, i, lineEnd);
  let wordEnd = wordStart;
  while (wordEnd < lineEnd && !isBlank(source[wordEnd])) wordEnd += 1;
  const word = source.slice(wordStart, wordEnd);
  if (word === "" || word === flag.winner) return undefined;
  if (asciiLower(word) !== value) return undefined;
  return [
    {
      range: { start: wordStart, end: wordEnd },
      text: flag.winner,
      checkId: dimension,
    },
  ];
}

/** The longest run of `char` at the start of a line, after its indentation. */
function runAtLineStart(
  source: string,
  line: BlockLine,
  char: FenceChar,
): number {
  let i = skipBlanks(source, line.start, line.end);
  const begin = i;
  while (i < line.end && source[i] === char) i += 1;
  return i - begin;
}

/** The length of a fence that no content line can end early. */
function fenceLengthFor(
  source: string,
  lines: readonly BlockLine[],
  char: FenceChar,
  wanted: number,
): number {
  let longest = 0;
  for (const line of lines) {
    longest = Math.max(longest, runAtLineStart(source, line, char));
  }
  return longest >= wanted ? longest + 1 : wanted;
}

function fenceToFenceEdits(
  flag: CheckFlag,
  source: string,
  block: Block,
  from: FenceChar,
  to: FenceChar,
): readonly FixEdit[] | undefined {
  const open = openingFence(source, block);
  if (open?.char !== from) return undefined;
  const first = block.lines[0];
  if (first === undefined) return undefined;
  if (to === "`" && source.slice(open.after, first.end).includes("`")) {
    return undefined;
  }
  const close = closingFence(source, block, open);
  if (close === undefined) return undefined;
  const length = fenceLengthFor(
    source,
    block.lines.slice(1, -1),
    to,
    open.length,
  );
  const fence = to.repeat(length);
  const checkId = flag.observation.dimension;
  return [
    {
      range: { start: block.start, end: block.start + open.length },
      text: fence,
      checkId,
    },
    {
      range: { start: close.start, end: close.start + close.length },
      text: fence,
      checkId,
    },
  ];
}

/**
 * Backticks and tildes swap for each other. An indented block is never fenced:
 * on Hugo and Docusaurus sites indented text is often a shortcode or a tag
 * (`{{< /collapse >}}`, `<Lightbox />`), not code, and a fence would break
 * the page.
 */
function fenceEdits(
  flag: CheckFlag,
  source: string,
): readonly FixEdit[] | undefined {
  const { value, range } = flag.observation;
  const block = readBlock(source, range);
  if (block === undefined) return undefined;
  if (value === "backticks" && flag.winner === "tildes") {
    return fenceToFenceEdits(flag, source, block, "`", "~");
  }
  if (value === "tildes" && flag.winner === "backticks") {
    return fenceToFenceEdits(flag, source, block, "~", "`");
  }
  // An indented block is left for the writer, whatever the house style.
  return undefined;
}

function removePromptEdits(
  flag: CheckFlag,
  source: string,
  lines: readonly BlockLine[],
): readonly FixEdit[] {
  const edits: FixEdit[] = [];
  for (const line of lines) {
    const at = skipBlanks(source, line.start, line.end);
    if (at + 1 < line.end && source[at] === "$" && source[at + 1] === " ") {
      edits.push({
        range: { start: at, end: at + 2 },
        text: "",
        checkId: flag.observation.dimension,
      });
    }
  }
  return edits;
}

function addPromptEdits(
  flag: CheckFlag,
  source: string,
  lines: readonly BlockLine[],
): readonly FixEdit[] | undefined {
  const edits: FixEdit[] = [];
  for (const line of lines) {
    const at = skipBlanks(source, line.start, line.end);
    if (at >= line.end) continue;
    const text = source.slice(at, line.end);
    if (text.startsWith("$") || text.includes("<<")) return undefined;
    if (text.trimEnd().endsWith("\\")) return undefined;
    if (text.startsWith("#")) continue;
    edits.push({
      range: { start: at, end: at },
      text: "$ ",
      checkId: flag.observation.dimension,
    });
  }
  return edits;
}

function promptEdits(
  flag: CheckFlag,
  source: string,
): readonly FixEdit[] | undefined {
  const { value, range } = flag.observation;
  const wanted = value === "dollar" && flag.winner === "none";
  const adding = value === "none" && flag.winner === "dollar";
  if (!wanted && !adding) return undefined;
  const block = readBlock(source, range);
  if (block === undefined) return undefined;
  const lines = contentLines(source, block);
  if (lines === undefined) return undefined;
  return wanted
    ? removePromptEdits(flag, source, lines)
    : addPromptEdits(flag, source, lines);
}

/**
 * Fixes for `code.lang-name.<group>`, `code.fence` and `code.shell-prompt`
 * flags; undefined for any other check, or when the block can't be fixed
 * safely. Same contract as flagFixEdits.
 */
export function codeBlockFixEdits(
  flag: CheckFlag,
  source: string,
): readonly FixEdit[] | undefined {
  const { dimension, range } = flag.observation;
  if (!isUsableRange(range, source.length)) return undefined;
  let edits: readonly FixEdit[] | undefined;
  if (dimension.startsWith(LANG_NAME_PREFIX)) {
    edits = langNameEdits(flag, source);
  } else if (dimension === "code.fence") {
    edits = fenceEdits(flag, source);
  } else if (dimension === "code.shell-prompt") {
    edits = promptEdits(flag, source);
  }
  return edits === undefined || edits.length === 0 ? undefined : edits;
}
