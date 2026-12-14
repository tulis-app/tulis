import { termKey } from "./term-key.js";

const WORD = /^[a-z]+(?:-[a-z]+)*$/;
const WHITESPACE = /\s+/gu;
const VOWELS = "aeiou";

interface IrregularVerb {
  /** Replaces the regular -ed forms. */
  readonly past: readonly string[];
  /** Replaces the regular -s form. */
  readonly third?: string;
}

function verb(past: readonly string[], third?: string): IrregularVerb {
  return third === undefined ? { past } : { past, third };
}

const IRREGULAR_VERBS: ReadonlyMap<string, IrregularVerb> = new Map([
  ["begin", verb(["began", "begun"])],
  ["break", verb(["broke", "broken"])],
  ["bring", verb(["brought"])],
  ["build", verb(["built"])],
  ["buy", verb(["bought"])],
  ["choose", verb(["chose", "chosen"])],
  ["come", verb(["came"])],
  ["cut", verb(["cut"])],
  ["do", verb(["did", "done"], "does")],
  ["draw", verb(["drew", "drawn"])],
  ["drive", verb(["drove", "driven"])],
  ["find", verb(["found"])],
  ["forget", verb(["forgot", "forgotten"])],
  ["freeze", verb(["froze", "frozen"])],
  ["get", verb(["got", "gotten"])],
  ["give", verb(["gave", "given"])],
  ["go", verb(["went", "gone"], "goes")],
  ["grow", verb(["grew", "grown"])],
  ["have", verb(["had"], "has")],
  ["hide", verb(["hid", "hidden"])],
  ["hold", verb(["held"])],
  ["keep", verb(["kept"])],
  ["know", verb(["knew", "known"])],
  ["lead", verb(["led"])],
  ["lose", verb(["lost"])],
  ["make", verb(["made"])],
  ["mean", verb(["meant"])],
  ["meet", verb(["met"])],
  ["put", verb(["put"])],
  ["read", verb(["read"])],
  ["rebuild", verb(["rebuilt"])],
  ["rerun", verb(["reran"])],
  ["reset", verb(["reset"])],
  ["rewrite", verb(["rewrote", "rewritten"])],
  ["run", verb(["ran"])],
  ["say", verb(["said"])],
  ["see", verb(["saw", "seen"])],
  ["sell", verb(["sold"])],
  ["send", verb(["sent"])],
  ["set", verb(["set"])],
  ["show", verb(["showed", "shown"])],
  ["shut", verb(["shut"])],
  ["sit", verb(["sat"])],
  ["spend", verb(["spent"])],
  ["split", verb(["split"])],
  ["stand", verb(["stood"])],
  ["take", verb(["took", "taken"])],
  ["teach", verb(["taught"])],
  ["tell", verb(["told"])],
  ["think", verb(["thought"])],
  ["throw", verb(["threw", "thrown"])],
  ["undo", verb(["undid", "undone"])],
  ["understand", verb(["understood"])],
  ["withdraw", verb(["withdrew", "withdrawn"])],
  ["write", verb(["wrote", "written"])],
  ["override", verb(["overrode", "overridden"])],
  ["overwrite", verb(["overwrote", "overwritten"])],
]);

function isConsonant(char: string | undefined): boolean {
  return (
    char !== undefined && char >= "a" && char <= "z" && !VOWELS.includes(char)
  );
}

function endsConsonantY(word: string): boolean {
  return word.endsWith("y") && isConsonant(word[word.length - 2]);
}

/** The -s ending: "logs", "fixes", "applies". */
function addS(word: string): string {
  if (
    word.endsWith("s") ||
    word.endsWith("x") ||
    word.endsWith("z") ||
    word.endsWith("ch") ||
    word.endsWith("sh")
  ) {
    return word + "es";
  }
  if (endsConsonantY(word)) {
    return word.slice(0, -1) + "ies";
  }
  return word + "s";
}

function addEd(word: string): string {
  if (word.endsWith("e")) {
    return word + "d";
  }
  if (endsConsonantY(word)) {
    return word.slice(0, -1) + "ied";
  }
  return word + "ed";
}

function addIng(word: string): string {
  if (word.endsWith("ie")) {
    return word.slice(0, -2) + "ying";
  }
  if (
    word.endsWith("e") &&
    !word.endsWith("ee") &&
    !word.endsWith("ye") &&
    !word.endsWith("oe")
  ) {
    return word.slice(0, -1) + "ing";
  }
  return word + "ing";
}

/** Consonant, vowel, consonant at the end, the last one not w, x or y. */
function doublesLastLetter(word: string): boolean {
  const n = word.length;
  const last = word[n - 1];
  return (
    n >= 3 &&
    isConsonant(word[n - 3]) &&
    VOWELS.includes(word[n - 2] ?? "") &&
    isConsonant(last) &&
    last !== "w" &&
    last !== "x" &&
    last !== "y"
  );
}

interface VerbForms {
  readonly third: string;
  /** Every accepted past form; the first is the one to write. */
  readonly past: readonly string[];
  readonly ing: string;
  /** The doubled-letter forms ("logged", "logging"), when the word doubles. */
  readonly doubledPast?: string;
  readonly doubledIng?: string;
}

function verbForms(word: string): VerbForms {
  const irregular = IRREGULAR_VERBS.get(word);
  const base = {
    third: irregular?.third ?? addS(word),
    past: irregular === undefined ? [addEd(word)] : irregular.past,
    ing: addIng(word),
  };
  if (!doublesLastLetter(word)) {
    return base;
  }
  const last = word.slice(-1);
  const doubledIng = word + last + "ing";
  return irregular === undefined
    ? { ...base, doubledPast: word + last + "ed", doubledIng }
    : { ...base, doubledIng };
}

function isInflectable(word: string): boolean {
  return word.length >= 2 && WORD.test(word);
}

export type WordForm = "base" | "third" | "past" | "ing" | "plural";

/** Lower case words of a variant, whitespace collapsed. */
function wordsOf(variant: string): string[] {
  return variant.toLowerCase().replace(WHITESPACE, " ").trim().split(" ");
}

/**
 * Every spelling a variant takes, labelled with its form, in the order
 * `inflectedForms` lists them (may repeat the variant itself).
 */
function labelledForms(
  variant: string,
): readonly (readonly [WordForm, string])[] {
  const words = wordsOf(variant);
  const first = words[0] ?? "";
  const rest = words.slice(1);
  const found: (readonly [WordForm, string])[] = [];
  const add = (form: WordForm, word: string): void => {
    found.push([form, [word, ...rest].join(" ")]);
  };

  if (isInflectable(first)) {
    const forms = verbForms(first);
    add("third", forms.third);
    for (const past of forms.past) {
      add("past", past);
    }
    add("ing", forms.ing);
    if (forms.doubledPast !== undefined) {
      add("past", forms.doubledPast);
    }
    if (forms.doubledIng !== undefined) {
      add("ing", forms.doubledIng);
    }
  }
  const last = words[words.length - 1] ?? "";
  if (words.length >= 2 && isInflectable(last)) {
    found.push(["plural", [...words.slice(0, -1), addS(last)].join(" ")]);
  }
  return found;
}

/**
 * Spellings of a variant other than the variant itself, lower case, no
 * repeats, never the variant's own spelling.
 */
export function inflectedForms(variant: string): readonly string[] {
  const lowered = wordsOf(variant).join(" ");
  const found = new Set(labelledForms(variant).map(([, text]) => text));
  found.delete(lowered);
  return [...found];
}

/**
 * Which form of `base` the writer typed in `written`, comparing spelling
 * keys (hyphens, spaces and case do not matter). Undefined when it is none
 * of them. The base spelling wins over a form that looks the same
 * ("set up" past "set up").
 */
export function wordFormOf(
  base: string,
  written: string,
): WordForm | undefined {
  const key = termKey(written);
  if (key === termKey(base)) {
    return "base";
  }
  for (const [form, text] of labelledForms(base)) {
    if (termKey(text) === key) {
      return form;
    }
  }
  return undefined;
}

/**
 * One vowel group, so a final consonant doubles ("log", not "open").
 * `inflectedForms` accepts both spellings, but writing needs one, and the
 * winners we write are short common verbs, so a simple syllable count is
 * enough: a longer word ("submit") gets no doubled letter ("submited").
 */
function isOneSyllable(word: string): boolean {
  let groups = 0;
  let inVowels = false;
  for (const char of word) {
    const isVowel = VOWELS.includes(char) || char === "y";
    if (isVowel && !inVowels) {
      groups += 1;
    }
    inVowels = isVowel;
  }
  return groups === 1;
}

function writtenVerbForm(
  word: string,
  form: WordForm,
  doubleLast = false,
): string | undefined {
  const forms = verbForms(word);
  const doubles = doubleLast || isOneSyllable(word);
  if (form === "third") {
    return forms.third;
  }
  if (form === "past") {
    return (doubles ? forms.doubledPast : undefined) ?? forms.past[0];
  }
  return (doubles ? forms.doubledIng : undefined) ?? forms.ing;
}

/**
 * The variant in the given form, for writing: the first word takes the verb
 * endings, the last word takes the plural. Other words keep their spelling.
 * The variant comes back unchanged for "base", for a plural of a single word
 * (the matcher only lists plurals of multi-word variants), and when the word
 * that must change is not plain lower case letters ("API" has no plural here).
 */
export function applyWordForm(variant: string, form: WordForm): string {
  if (form === "base") {
    return variant;
  }
  const words = variant.trim().replace(WHITESPACE, " ").split(" ");
  if (form === "plural" && words.length < 2) {
    return variant;
  }
  const index = form === "plural" ? words.length - 1 : 0;
  const word = words[index] ?? "";
  if (!isInflectable(word)) {
    return variant;
  }
  const changed = form === "plural" ? addS(word) : writtenVerbForm(word, form);
  if (changed === undefined) {
    return variant;
  }
  return words.with(index, changed).join(" ");
}

const PIECE_BREAKS = /[\s\u2010\u2011-]+/u;

/** Spelling keys of the words of a text, split at spaces and hyphens. */
function pieceKeys(text: string): string[] {
  return text
    .split(PIECE_BREAKS)
    .map(termKey)
    .filter((key) => key !== "");
}

function commonPrefix(a: string, b: string): number {
  const limit = Math.min(a.length, b.length);
  let i = 0;
  while (i < limit && a[i] === b[i]) {
    i += 1;
  }
  return i;
}

/**
 * Whether the writer's ending sits on the last word of the base variant
 * ("datasources", "use-cases", "version-controlled", "file names") and not
 * on the first of several ("logged in", "setting up"). A single word counts
 * as its last word for "-s" only. The ending starts where the writer's spelling stops
 * matching the base spelling; one that starts at a word boundary belongs to
 * the word before it.
 */
function endsOnLastWord(
  base: string,
  written: string,
  form: WordForm,
): boolean {
  const keys = pieceKeys(base);
  if (keys.length < 2) {
    // One plain word: a plural "-s" is on its last word, but "-ed" and "-ing"
    // mean a verb ("configured" for "set up"), so they keep working as the
    // first word of the winner.
    return form === "third" || form === "plural";
  }
  const lastStart = keys.join("").length - (keys[keys.length - 1] ?? "").length;
  return commonPrefix(termKey(base), termKey(written)) > lastStart;
}

/** Whether the writer doubled the last letter of the base's last word. */
function writerDoubled(base: string, written: string): boolean {
  const baseLast = pieceKeys(base).at(-1) ?? "";
  const writtenLast = pieceKeys(written).at(-1) ?? "";
  return (
    baseLast !== "" &&
    writtenLast.length > baseLast.length &&
    writtenLast.startsWith(baseLast + baseLast.slice(-1))
  );
}

/**
 * The winning variant in the same form the writer used for the base: the
 * ending goes on the winner's word at the same end as in the base. An ending
 * on the base's last word goes on the winner's last word ("-s" as a plural,
 * "-ed" and "-ing" as endings, a doubled letter kept when the writer doubled
 * it); otherwise it works like `applyWordForm`. The winner comes back
 * unchanged when its word is not plain lower case letters.
 */
export function applyWrittenForm(
  winner: string,
  base: string,
  written: string,
): string {
  const form = wordFormOf(base, written) ?? "base";
  if (form === "base" || !endsOnLastWord(base, written, form)) {
    return applyWordForm(winner, form);
  }
  const words = winner.trim().replace(WHITESPACE, " ").split(" ");
  const index = words.length - 1;
  const word = words[index] ?? "";
  if (!isInflectable(word)) {
    return winner;
  }
  const changed =
    form === "third" || form === "plural"
      ? addS(word)
      : writtenVerbForm(word, form, writerDoubled(base, written));
  return changed === undefined ? winner : words.with(index, changed).join(" ");
}
