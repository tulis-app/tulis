import type { Token } from "../language/tokens.js";

export type HeadingCase = "sentence" | "title";

/**
 * Title-case styles leave these words lowercase, so they say nothing about
 * the heading's case. Compared in lowercase.
 */
export const MINOR_WORDS: ReadonlySet<string> = new Set([
  "a",
  "an",
  "the",
  "and",
  "but",
  "or",
  "nor",
  "for",
  "so",
  "yet",
  "as",
  "at",
  "by",
  "from",
  "in",
  "into",
  "of",
  "off",
  "on",
  "onto",
  "out",
  "over",
  "per",
  "to",
  "up",
  "via",
  "with",
  "vs",
  "versus",
]);

/** Punctuation after which a new phrase starts. */
const START_PUNCTUATION: ReadonlySet<string> = new Set([
  ":",
  ".",
  "?",
  "!",
  "(",
  "-",
  "–",
  "—",
]);

type LetterCase = "upper" | "lower" | "none";

function caseOf(char: string): LetterCase {
  const lower = char.toLowerCase();
  const upper = char.toUpperCase();
  if (lower === upper) return "none";
  return char === upper ? "upper" : "lower";
}

function hasUpper(text: string): boolean {
  for (const char of text) {
    if (caseOf(char) === "upper") return true;
  }
  return false;
}

/** The case of the word's first letter, or undefined when it is not countable. */
function countableCase(text: string): "upper" | "lower" | undefined {
  const chars = Array.from(text);
  if (chars.length <= 1) return undefined;
  for (const char of chars) {
    if (/\p{N}/u.test(char) || char === "." || char === "_") return undefined;
  }
  for (const part of text.split("-")) {
    const partChars = Array.from(part);
    if (hasUpper(partChars.slice(1).join(""))) return undefined;
  }
  const first = caseOf(chars[0] ?? "");
  if (first === "none") return undefined;
  if (MINOR_WORDS.has(text.toLowerCase())) return undefined;
  return first;
}

/**
 * The key a word has in a set of proper nouns: NFC-normalised, lowercase,
 * with one trailing 's or right-quote 's removed.
 */
export function properNounKey(word: string): string {
  const lower = word.normalize("NFC").toLowerCase();
  if (lower.endsWith("'s") || lower.endsWith("\u2019s")) {
    return lower.slice(0, -2);
  }
  return lower;
}

export interface CountableWord {
  readonly text: string;
  readonly letterCase: "upper" | "lower";
  /** The first word, or the first after a phrase separator. */
  readonly atStart: boolean;
}

/** The countable words of a token list, in order, with their start flag. */
export function* countableWords(
  tokens: readonly Token[],
): Generator<CountableWord> {
  let atStart = true;
  for (const token of tokens) {
    if (token.kind === "punctuation") {
      if (START_PUNCTUATION.has(token.text)) atStart = true;
      continue;
    }
    if (token.kind !== "word") continue;
    const wasStart = atStart;
    atStart = false;
    const letterCase = countableCase(token.text);
    if (letterCase === undefined) continue;
    yield { text: token.text, letterCase, atStart: wasStart };
  }
}

/**
 * undefined when the heading has too few countable words to tell. A
 * capitalised word in `properNouns` (keys from `properNounKey`) is counted
 * but never decides.
 */
export function headingCase(
  tokens: readonly Token[],
  properNouns?: ReadonlySet<string>,
): HeadingCase | undefined {
  let countable = 0;
  let upperDeciding = false;
  let lowerDeciding = false;
  for (const word of countableWords(tokens)) {
    countable += 1;
    if (word.atStart) continue;
    if (word.letterCase === "lower") lowerDeciding = true;
    else if (properNouns?.has(properNounKey(word.text)) !== true) {
      upperDeciding = true;
    }
  }
  if (countable < 2) return undefined;
  if (lowerDeciding) return "sentence";
  return upperDeciding ? "title" : undefined;
}

/**
 * properNounKey of each capitalised word not at a phrase start, no repeats,
 * sorted. Words whose key is in `names` are left out: a name keeps its
 * capitals in any style, so it never decides the case.
 */
export function titleDecidingKeys(
  tokens: readonly Token[],
  names?: ReadonlySet<string>,
): string[] {
  const keys = new Set<string>();
  for (const word of countableWords(tokens)) {
    if (word.atStart || word.letterCase !== "upper") continue;
    const key = properNounKey(word.text);
    if (names?.has(key) === true) continue;
    keys.add(key);
  }
  return [...keys].sort();
}

/** The most tokens one acronym looks back over (words and skipped ones). */
const MAX_ACRONYM_WALK = 32;
const MAX_ACRONYM_LETTERS = 8;

function isAsciiLetter(code: number): boolean {
  return (code >= 65 && code <= 90) || (code >= 97 && code <= 122);
}

/** The capitals of a 2 to 8 letter ASCII word with at least 2 capitals, or undefined. */
function acronymLetters(text: string): string | undefined {
  if (text.length < 2 || text.length > MAX_ACRONYM_LETTERS) return undefined;
  let capitals = "";
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (!isAsciiLetter(code)) return undefined;
    if (code <= 90) capitals += text.charAt(i);
  }
  if (capitals.length < 2 || text.charAt(0) !== capitals.charAt(0)) {
    return undefined;
  }
  return capitals;
}

interface AcronymWords {
  /** One word per letter, nearest last. */
  readonly words: string[];
  /** Whole hyphenated tokens (Role-Based) that supplied some of the words. */
  readonly hyphenated: string[];
}

/** The words just before index `open`, one per letter; undefined when too few. */
function wordsBeforeAcronym(
  tokens: readonly Token[],
  open: number,
  count: number,
): AcronymWords | undefined {
  const words: string[] = [];
  const hyphenated: string[] = [];
  const stop = Math.max(-1, open - 1 - MAX_ACRONYM_WALK);
  for (let j = open - 1; j > stop && words.length < count; j -= 1) {
    const token = tokens[j];
    if (token === undefined) break;
    if (token.kind === "word") {
      // A hyphenated word (Role-Based) counts as one word per part.
      const parts = token.text.split("-");
      if (parts.length > 1) hyphenated.push(token.text);
      for (let k = parts.length - 1; k >= 0 && words.length < count; k -= 1) {
        const part = parts[k] ?? "";
        if (part !== "" && !MINOR_WORDS.has(part.toLowerCase())) {
          words.unshift(part);
        }
      }
    } else if (token.kind !== "punctuation" || token.text !== "-") {
      break;
    }
  }
  return words.length === count ? { words, hyphenated } : undefined;
}

/**
 * The keys of words an acronym in brackets spells out: for "Role Based
 * Access Control (RBAC)", role, based, access and control. Minor words and
 * hyphens between them are skipped. Nothing is added unless every word's
 * first letter matches the acronym's letters in order. Each acronym looks
 * back at most MAX_ACRONYM_WALK tokens, so the work is linear.
 */
export function acronymNameKeys(tokens: readonly Token[]): Set<string> {
  const names = new Set<string>();
  for (let i = 0; i + 2 < tokens.length; i += 1) {
    const open = tokens[i];
    const word = tokens[i + 1];
    const close = tokens[i + 2];
    if (
      open?.kind !== "punctuation" ||
      open.text !== "(" ||
      word?.kind !== "word" ||
      close?.kind !== "punctuation" ||
      close.text !== ")"
    ) {
      continue;
    }
    const letters = acronymLetters(word.text);
    if (letters === undefined) continue;
    const before = wordsBeforeAcronym(tokens, i, letters.length);
    if (before === undefined) continue;
    const matches = before.words.every(
      (text, index) => text.charAt(0).toUpperCase() === letters.charAt(index),
    );
    if (!matches) continue;
    // The whole hyphenated word is a name too: it is what the heading's own
    // deciding key is.
    for (const text of [...before.words, ...before.hyphenated]) {
      names.add(properNounKey(text));
    }
  }
  return names;
}
