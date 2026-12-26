/**
 * Escaping for text from the repo that ends up in the Markdown report.
 * Everything that is not a display constant goes through these functions.
 */

/** Longest text kept, in code points, before the cut mark. */
const MAX_TEXT_CODE_POINTS = 200;
const REPLACEMENT = String.fromCodePoint(0xfffd);
const ELLIPSIS = String.fromCodePoint(0x2026);
/**
 * Characters that can change Markdown anywhere in a line. Others (such as
 * `.`, `/`, `:` and `'`) stay plain so the raw text stays easy to read.
 */
const ALWAYS_ESCAPED = "\\`*[]()<>&|!#~";
/** Characters that start a list item or setext underline at the start of text. */
const START_ESCAPED = "-+=";
/** Characters encodeURIComponent leaves alone that a link destination must not hold. */
const EXTRA_ENCODED = new Map<string, string>([
  ["(", "%28"],
  [")", "%29"],
  ["'", "%27"],
  ["*", "%2A"],
  ["!", "%21"],
  ["~", "%7E"],
]);

function isControl(code: number): boolean {
  return (
    code <= 0x1f ||
    (code >= 0x7f && code <= 0x9f) ||
    code === 0x2028 ||
    code === 0x2029
  );
}

function isBidiOrBom(code: number): boolean {
  return (
    code === 0x200e ||
    code === 0x200f ||
    (code >= 0x202a && code <= 0x202e) ||
    (code >= 0x2066 && code <= 0x2069) ||
    code === 0xfeff
  );
}

function isSurrogate(code: number): boolean {
  return code >= 0xd800 && code <= 0xdfff;
}

/** Invisible, so a reader sees the same text; it only splits what a GFM autolink needs. */
const BREAK = String.fromCodePoint(0x200b);

/**
 * GFM turns `www.x`, `http://x` and `a@b.c` in the text into links even when
 * every character is backslash-escaped, because the autolink step reads the
 * unescaped text. Splitting those three shapes with a zero-width space stops
 * it.
 */
function breakAutolinks(text: string): string {
  let out = "";
  for (let i = 0; i < text.length; i += 1) {
    const char = text.charAt(i);
    if (
      char === "." &&
      text.slice(Math.max(0, i - 3), i).toLowerCase() === "www"
    ) {
      out += BREAK;
    }
    out += char;
    if (char === "@" || (char === ":" && text.startsWith("//", i + 1))) {
      out += BREAK;
    }
  }
  return out;
}

/**
 * Cuts the text at 200 code points and replaces control characters, bidi
 * controls, the BOM and lone surrogates, so it is one safe line.
 */
export function cleanReportText(text: string): string {
  let clean = "";
  let count = 0;
  for (const char of text) {
    if (count === MAX_TEXT_CODE_POINTS) {
      clean += ELLIPSIS;
      break;
    }
    count += 1;
    const code = char.codePointAt(0) ?? 0;
    if (isControl(code)) {
      clean += " ";
    } else if (isBidiOrBom(code) || isSurrogate(code)) {
      clean += REPLACEMENT;
    } else {
      clean += char;
    }
  }
  return clean;
}

/**
 * Makes untrusted text safe to put in a Markdown paragraph, heading, list
 * item or table cell: it can't become a link, HTML, an image or a table break.
 */
export function escapeMarkdownText(text: string): string {
  return escapeSyntax(breakAutolinks(cleanReportText(text)));
}

function isDigit(char: string): boolean {
  return char >= "0" && char <= "9";
}

const LETTER_OR_DIGIT = /^[\p{L}\p{N}]$/u;

/**
 * An underscore between two letters or digits can neither open nor close
 * emphasis (CommonMark: it is both left- and right-flanking, and the
 * characters around it are not punctuation), so it can stay plain. Any other
 * underscore, including each one in a run, is escaped.
 */
function isIntrawordUnderscore(
  chars: readonly string[],
  index: number,
): boolean {
  const before = chars[index - 1];
  const after = chars[index + 1];
  return (
    before !== undefined &&
    after !== undefined &&
    LETTER_OR_DIGIT.test(before) &&
    LETTER_OR_DIGIT.test(after)
  );
}

/**
 * Backslash-escapes what can change Markdown. Callers put the text right
 * after "- " or "| ", so a start such as "1. x" or "- x" would open a nested
 * list; those starts are escaped too.
 */
function escapeSyntax(text: string): string {
  const chars = Array.from(text);
  let digitsEnd = 0;
  while (digitsEnd < chars.length && isDigit(chars[digitsEnd] ?? "")) {
    digitsEnd += 1;
  }
  const marker = chars[digitsEnd] ?? "";
  const startsOrderedItem = digitsEnd > 0 && (marker === "." || marker === ")");
  let out = "";
  for (const [i, char] of chars.entries()) {
    const escape =
      ALWAYS_ESCAPED.includes(char) ||
      (char === "_" && !isIntrawordUnderscore(chars, i)) ||
      (i === 0 && START_ESCAPED.includes(char)) ||
      (startsOrderedItem && i === digitsEnd);
    out += escape ? "\\" + char : char;
  }
  return out;
}

function encodeSegment(segment: string): string {
  let clean = "";
  for (const char of segment) {
    const code = char.codePointAt(0) ?? 0;
    clean += isSurrogate(code) ? REPLACEMENT : char;
  }
  let out = "";
  for (const char of encodeURIComponent(clean)) {
    out += EXTRA_ENCODED.get(char) ?? char;
  }
  return out;
}

/** A link to a line of a file in the repo; the destination is a relative, encoded path. */
export function markdownLink(text: string, file: string, line: number): string {
  const path = file.split("/").map(encodeSegment).join("/");
  return `[${escapeMarkdownText(text)}](${path}#L${String(line)})`;
}

/** A code span for display constants only; never pass text from the repo. */
export function codeSpan(text: string): string {
  let longest = 0;
  let run = 0;
  for (const char of text) {
    run = char === "`" ? run + 1 : 0;
    longest = Math.max(longest, run);
  }
  const fence = "`".repeat(longest + 1);
  const pad =
    text.startsWith("`") ||
    text.endsWith("`") ||
    text.startsWith(" ") ||
    text.endsWith(" ")
      ? " "
      : "";
  return `${fence}${pad}${text}${pad}${fence}`;
}

/**
 * A code span for text from the repo: cleaned like escaped text. In a table
 * cell (`inTable`, the default) each `|` is escaped so it can't split the
 * cell; in a list item it is left alone. Backticks in the text are safe (the
 * fence is longer than any run inside).
 */
export function safeCodeSpan(text: string, inTable = true): string {
  const clean = cleanReportText(text);
  return codeSpan(inTable ? clean.replaceAll("|", "\\|") : clean);
}
