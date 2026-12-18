import { FUNCTION_WORDS, PARTICLES } from "../discovery/split-filter.js";
import { termKey } from "../terms/term-key.js";
import { wordFormOf } from "../terms/word-forms.js";
import { MAX_SWAP_WORDS } from "./history-model.js";

/** Small words that make a swap too thin to learn from, beyond the shared lists. */
const EXTRA_SMALL_WORDS: ReadonlySet<string> = new Set([
  "to",
  "of",
  "for",
  "with",
  "at",
  "by",
  "from",
  "into",
  "onto",
  "as",
  "is",
  "are",
  "was",
  "were",
  "be",
  "been",
  "it",
  "its",
  "it's",
  "this",
  "that",
  "these",
  "those",
  "you",
  "your",
  "we",
  "our",
  "they",
  "their",
  "can",
  "will",
  "should",
  "must",
  "may",
  "not",
  "no",
  "if",
  "then",
  "there",
  "here",
  "so",
]);

const WHITESPACE_RUN = /\s+/gu;
const HYPHENS = new RegExp(
  `[${String.fromCodePoint(0x2010)}${String.fromCodePoint(0x2011)}]`,
  "gu",
);
const SOFT_HYPHEN = new RegExp(String.fromCodePoint(0xad), "gu");
const RIGHT_QUOTE = new RegExp(String.fromCodePoint(0x2019), "gu");
const SWAP_CHARACTERS = /^[\p{L}\p{M}\-' ]+$/u;
const A_LETTER = /\p{L}/u;

/**
 * A side of a change in swap spelling: NFC, lower case, U+2010 and U+2011 as
 * "-", soft hyphens removed, U+2019 as "'", runs of white space as one space,
 * ends trimmed.
 */
export function swapSpelling(text: string): string {
  return text
    .normalize("NFC")
    .toLowerCase()
    .replace(HYPHENS, "-")
    .replace(SOFT_HYPHEN, "")
    .replace(RIGHT_QUOTE, "'")
    .replace(WHITESPACE_RUN, " ")
    .trim();
}

/** Whether a side is short and made of letters, marks, hyphens and apostrophes. */
export function isSwapSide(side: string): boolean {
  if (side === "" || !SWAP_CHARACTERS.test(side) || !A_LETTER.test(side)) {
    return false;
  }
  return side.split(" ").length <= MAX_SWAP_WORDS;
}

export function isEdgeWord(word: string): boolean {
  return FUNCTION_WORDS.has(word) || PARTICLES.has(word);
}

function isSmallWord(word: string): boolean {
  return isEdgeWord(word) || EXTRA_SMALL_WORDS.has(word);
}

export function onlySmallWords(side: string): boolean {
  return side.split(" ").every(isSmallWord);
}

/** Both sides are forms of one word ("click" and "clicks"), not just respelled. */
export function areWordForms(a: string, b: string): boolean {
  if (termKey(a) === termKey(b)) {
    return false;
  }
  return wordFormOf(a, b) !== undefined || wordFormOf(b, a) !== undefined;
}
