import { tagSentence } from "./tag-tokens.js";
import type { Token } from "./tokens.js";

function word(text: string, start: number): Token {
  const end = start + text.length;
  return {
    text,
    kind: "word",
    placeholder: undefined,
    maskedStart: start,
    maskedEnd: end,
    source: { start, end },
  };
}

const SENTENCE: readonly Token[] = [
  word("Open", 0),
  word("the", 5),
  word("page", 9),
];

let warm = false;

/**
 * Tags one constant sentence, once per process. Call it before reading a doc
 * under a time limit: the tagger's library builds its tables on first use, and
 * a stop during that build leaves it broken for the rest of the process.
 */
export function warmUpTagger(): void {
  if (warm) return;
  tagSentence(SENTENCE);
  warm = true;
}
