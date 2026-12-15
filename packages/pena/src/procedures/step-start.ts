import { findImperativeStart } from "../language/imperative.js";
import {
  SENTENCE_START_VERBS,
  tagSentence,
  type TaggedToken,
} from "../language/tag-tokens.js";
import type { Token } from "../language/tokens.js";

export type StepStart = "imperative" | "other";

/** Most counting tokens allowed before the comma that ends a lead-in. */
export const MAX_LEAD_IN_WORDS = 12;

/** Most tokens after a comma that are tagged again. */
const RETAG_WINDOW = 32;

/** Most commas tried as the end of a lead-in. */
const MAX_COMMAS_TRIED = 3;

/** Most characters of bold text that are read. */
const MAX_BOLD_CHARS = 200;

/** Longest first word we lowercase. */
const LONGEST_WORD = 32;

/** Most nouns or adjectives a noun phrase may hold after its first word. */
const MAX_PHRASE_WORDS = 3;

/**
 * Command words that start a step even when the tagger reads them as nouns.
 * Used for steps only; the shared tagger list is not changed.
 */
export const STEP_COMMAND_WORDS: ReadonlySet<string> = new Set([
  "commit",
  "exec",
  "force-push",
  "hover",
  "provision",
  "query",
  "reset",
  "retry",
  "separate",
  "ssh",
  "toggle",
  "tail",
  "grant",
  "browse",
  "uncordon",
]);

/** Words that open a lead-in that sets the scene and gives no command. */
const CONTEXT_WORDS: ReadonlySet<string> = new Set([
  "if",
  "when",
  "whenever",
  "once",
  "after",
  "before",
  "while",
  "unless",
  "until",
  "by",
  "for",
  "in",
  "on",
  "under",
  "with",
  "without",
  "depending",
  "since",
  "as",
  "because",
  "although",
  "though",
  "where",
  "to",
  "at",
  "during",
  "from",
  "within",
  "upon",
  "given",
  "assuming",
]);

const MODALS: ReadonlySet<string> = new Set([
  "can",
  "could",
  "may",
  "might",
  "must",
  "should",
  "will",
  "would",
]);

/** Clear command verbs that start a bold step even when it is short. */
export const BOLD_COMMAND_VERBS: ReadonlySet<string> = new Set([
  "add",
  "assign",
  "choose",
  "compare",
  "configure",
  "confirm",
  "connect",
  "create",
  "decide",
  "define",
  "delete",
  "disable",
  "enable",
  "ensure",
  "identify",
  "install",
  "migrate",
  "navigate",
  "plan",
  "prepare",
  "register",
  "remove",
  "restart",
  "upgrade",
  "validate",
  "verify",
]);

const NEVER_ALWAYS: ReadonlySet<string> = new Set(["never", "always"]);

const LETTER = /\p{L}/u;
const DIGIT = /\p{N}/u;

function isCounting(token: Token): boolean {
  return (
    token.kind === "word" ||
    token.kind === "number" ||
    token.kind === "placeholder"
  );
}

function isPunctuation(token: Token | undefined, text: string): boolean {
  return token?.kind === "punctuation" && token.text === text;
}

/** The lowercase text of a word token, or undefined for other tokens and very long words. */
function lowerWord(token: Token | undefined): string | undefined {
  if (
    token === undefined ||
    token.kind !== "word" ||
    token.text.length > LONGEST_WORD
  ) {
    return undefined;
  }
  return token.text.toLowerCase();
}

function isCommandWord(word: string): boolean {
  return STEP_COMMAND_WORDS.has(word) || SENTENCE_START_VERBS.has(word);
}

function isNounLike(tag: TaggedToken): boolean {
  return (
    tag.kind === "word" &&
    (tag.pos === "noun" || tag.pos === "properNoun" || tag.pos === "adjective")
  );
}

/**
 * True when the first word starts a noun phrase with its own verb: one to
 * three nouns or adjectives, then a verb that is not the base form, or a base
 * form after a plural noun ("Query parameters are ...", "Reset tokens expire ...").
 */
function startsNounPhrase(tags: readonly TaggedToken[]): boolean {
  let index = 1;
  let last: TaggedToken | undefined;
  while (index <= MAX_PHRASE_WORDS) {
    const tag = tags[index];
    if (tag === undefined || !isNounLike(tag)) {
      break;
    }
    last = tag;
    index += 1;
  }
  const verb = tags[index];
  if (last === undefined || verb?.kind !== "word" || verb.pos !== "verb") {
    return false;
  }
  return verb.verbForm !== "base" || last.text.toLowerCase().endsWith("s");
}

/**
 * True when the first token is a base verb (the tagger's reading), or a
 * command word that does not start a noun phrase. The noun-phrase check only
 * stops a command word the tagger does not already read as a verb.
 */
function startsWithCommand(tags: readonly TaggedToken[]): boolean {
  if (findImperativeStart(tags) !== undefined) {
    return true;
  }
  const word = lowerWord(tags[0]);
  return word !== undefined && isCommandWord(word) && !startsNounPhrase(tags);
}

/** "Never" or "always" followed by a base verb or a command word. */
function startsNeverAlways(tags: readonly TaggedToken[]): boolean {
  const first = lowerWord(tags[0]);
  if (first === undefined || !NEVER_ALWAYS.has(first)) {
    return false;
  }
  const next = tags[1];
  if (next === undefined || next.kind !== "word") {
    return false;
  }
  if (next.pos === "verb" && next.verbForm === "base") {
    return true;
  }
  const word = lowerWord(next);
  return word !== undefined && isCommandWord(word);
}

/** True when the tokens from `from` on, tagged as their own sentence, start with a command. */
function startsImperative(tokens: readonly Token[], from: number): boolean {
  const window = tokens.slice(from, from + RETAG_WINDOW);
  if (window.length === 0) {
    return false;
  }
  const tags = tagSentence(window);
  return startsWithCommand(tags) || startsNeverAlways(tags);
}

/** True when the sentence starts with a one-word label and a colon. */
function hasLabel(tokens: readonly Token[]): boolean {
  return tokens[0]?.kind === "word" && isPunctuation(tokens[1], ":");
}

/** True when the tokens at `from` are one word ending in "ly", then a command. */
function startsAfterAdverb(tokens: readonly Token[], from: number): boolean {
  const word = lowerWord(tokens[from]);
  return (
    word !== undefined &&
    word.endsWith("ly") &&
    startsImperative(tokens, from + 1)
  );
}

/**
 * Reads the short lead-in at the start: "command" when it ends at one of the
 * first few commas and a command follows, "comma" when a comma ends it but
 * no command follows, "none" when no comma ends it.
 */
function readLeadIn(tokens: readonly Token[]): "command" | "comma" | "none" {
  let counted = 0;
  let tried = 0;
  for (let i = 0; i < tokens.length; i += 1) {
    const token = tokens[i];
    if (token === undefined) {
      break;
    }
    if (isCounting(token)) {
      counted += 1;
      if (counted > MAX_LEAD_IN_WORDS) {
        break;
      }
    } else if (
      isPunctuation(token, ",") &&
      counted >= 1 &&
      tokens[i + 1]?.kind === "word"
    ) {
      tried += 1;
      if (startsAfterAdverb(tokens, i + 1) || startsImperative(tokens, i + 1)) {
        return "command";
      }
      if (tried >= MAX_COMMAS_TRIED) {
        break;
      }
    }
  }
  return tried > 0 ? "comma" : "none";
}

/** True when the first word opens a clause that sets the scene ("If ...", "By default, ..."). */
function startsContextLeadIn(tokens: readonly Token[]): boolean {
  const word = lowerWord(tokens[0]);
  return word !== undefined && CONTEXT_WORDS.has(word);
}

/** "You" and a modal, with "also" or "then" allowed between. */
function startsYouModal(tokens: readonly Token[]): boolean {
  if (lowerWord(tokens[0]) !== "you") {
    return false;
  }
  const second = lowerWord(tokens[1]);
  const modal =
    second === "also" || second === "then" ? lowerWord(tokens[2]) : second;
  return modal !== undefined && MODALS.has(modal);
}

/** Drops link targets: "[text](url)" and "[text][ref]" become "text". */
function keepLinkText(text: string): string {
  let result = "";
  let i = 0;
  while (i < text.length) {
    const char = text.charAt(i);
    const close = char === "[" ? text.indexOf("]", i + 1) : -1;
    if (close === -1) {
      result += char;
      i += 1;
      continue;
    }
    result += text.slice(i + 1, close);
    i = close + 1;
    const opener = text.charAt(i);
    const closer = opener === "(" ? ")" : opener === "[" ? "]" : "";
    if (closer !== "") {
      const end = text.indexOf(closer, i + 1);
      if (end !== -1) {
        i = end + 1;
      }
    }
  }
  return result;
}

/** The text inside a bold span at `start` to `end` of the source, or undefined when it is not bold. */
function boldText(
  source: string,
  start: number,
  end: number,
): string | undefined {
  const marker = source.slice(start, start + 2);
  if (marker !== "**" && marker !== "__") {
    return undefined;
  }
  const innerEnd =
    end - 2 >= start + 2 && source.slice(end - 2, end) === marker
      ? end - 2
      : end;
  return keepLinkText(
    source.slice(start + 2, Math.min(innerEnd, start + 2 + MAX_BOLD_CHARS)),
  );
}

/** Splits plain text into word, number, code and punctuation tokens. Emphasis marks are skipped. */
function plainTokens(text: string): Token[] {
  const tokens: Token[] = [];
  const add = (start: number, end: number, kind: Token["kind"]): void => {
    tokens.push({
      text: text.slice(start, end),
      kind,
      placeholder: kind === "placeholder" ? "CODE" : undefined,
      maskedStart: start,
      maskedEnd: end,
      source: { start, end },
    });
  };
  let i = 0;
  while (i < text.length && tokens.length < RETAG_WINDOW) {
    const char = text.charAt(i);
    if (char.trim() === "" || char === "*" || char === "_") {
      i += 1;
    } else if (char === "`") {
      const close = text.indexOf("`", i + 1);
      const end = close === -1 ? i + 1 : close + 1;
      add(i, end, close === -1 ? "punctuation" : "placeholder");
      i = end;
    } else if (LETTER.test(char) || DIGIT.test(char)) {
      let end = i + 1;
      while (end < text.length) {
        const next = text.charAt(end);
        const joined =
          (next === "-" || next === "'") &&
          /[\p{L}\p{N}]/u.test(text.charAt(end + 1));
        if (!joined && !LETTER.test(next) && !DIGIT.test(next)) {
          break;
        }
        end += 1;
      }
      add(i, end, LETTER.test(text.slice(i, end)) ? "word" : "number");
      i = end;
    } else {
      add(i, i + 1, "punctuation");
      i += 1;
    }
  }
  return tokens;
}

/** True when, after only spaces, the source goes on with a lowercase letter. */
function continuesLowercase(source: string, from: number): boolean {
  let i = from;
  while (i < source.length && i < from + MAX_BOLD_CHARS && source[i] === " ") {
    i += 1;
  }
  const char = source.charAt(i);
  return LETTER.test(char) && char === char.toLowerCase();
}

/** True when a word after the first is a determiner, pronoun or preposition, or the text has inline code. */
function hasPhraseWord(tags: readonly TaggedToken[]): boolean {
  return tags.some(
    (tag, index) =>
      index > 0 &&
      (tag.kind === "placeholder" ||
        tag.pos === "determiner" ||
        tag.pos === "pronoun" ||
        tag.pos === "preposition"),
  );
}

/**
 * True when the first token is a bold placeholder and the words inside the
 * bold start with a command. The bold must have at least two words (one bold
 * word is a UI label), and either the sentence carries on in lowercase after
 * it or the bold holds a determiner, pronoun, preposition or inline code
 * after its first word (a short bold label is not a step).
 */
function startsWithBoldCommand(
  tokens: readonly Token[],
  source: string,
): boolean {
  const first = tokens[0];
  if (first?.kind !== "placeholder" || first.placeholder !== "UI") {
    return false;
  }
  const text = boldText(source, first.source.start, first.source.end);
  if (text === undefined) {
    return false;
  }
  const inner = plainTokens(text);
  if (inner.filter(isCounting).length < 2) {
    return false;
  }
  const tags = tagSentence(inner);
  const word = lowerWord(tags[0]);
  if (word !== undefined && BOLD_COMMAND_VERBS.has(word)) {
    return true;
  }
  if (!startsWithCommand(tags)) {
    return false;
  }
  return continuesLowercase(source, first.source.end) || hasPhraseWord(tags);
}

/**
 * Whether a procedure step starts with a command: a base verb or a command
 * word, allowing a label ("Optional: Select ..."), a short lead-in
 * ("In the sidebar, select ..."), "never" or "always", or a command in bold.
 * Undefined when the sentence has no word, number or placeholder, and when it
 * only sets the scene ("If ..., you must ...", "You can ...") and gives no command.
 * `tags` is one TaggedToken per token, in the same order. `source` is the
 * document source, used to read a bold command.
 */
export function stepStart(
  tokens: readonly Token[],
  tags: readonly TaggedToken[],
  source: string,
): StepStart | undefined {
  if (!tokens.some(isCounting)) {
    return undefined;
  }
  if (
    startsWithCommand(tags) ||
    startsNeverAlways(tags) ||
    startsWithBoldCommand(tokens, source)
  ) {
    return "imperative";
  }
  if (hasLabel(tokens)) {
    return startsImperative(tokens, 2) ? "imperative" : "other";
  }
  const leadIn = readLeadIn(tokens);
  if (leadIn === "command") {
    return "imperative";
  }
  if (
    (leadIn === "comma" && startsContextLeadIn(tokens)) ||
    startsYouModal(tokens)
  ) {
    return undefined;
  }
  return "other";
}
