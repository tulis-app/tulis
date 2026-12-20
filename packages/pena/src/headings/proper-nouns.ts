import type { PreparedDoc } from "../prepare/prepare-doc.js";
import { countableWords, properNounKey } from "./heading-case.js";

export { properNounKey };

export const MAX_DOC_WORD_KEYS = 10_000;
export const MAX_TOTAL_WORD_KEYS = 200_000;
export const MAX_PROPER_NOUNS = 10_000;
export const MAX_PROPER_NOUN_KEY_LENGTH = 100;
export const PROPER_NOUN_MIN_USES = 5;
export const PROPER_NOUN_MIN_SHARE = 0.9;
export const PROPER_NOUN_MIN_DOCS = 2;
/** A word the page itself capitalises this often, and never writes in lower case, is a name on that page. */
export const PAGE_NAME_MIN_USES = 2;

export interface WordCaseCount {
  readonly upper: number;
  readonly lower: number;
}

export interface WordCaseTotal {
  readonly upper: number;
  readonly lower: number;
  /** Docs with upper > 0. */
  readonly docs: number;
}

/**
 * The most used written form of a word in one doc, with its count, and how
 * often the word was written in a marked form in that doc.
 */
export interface WordForm {
  readonly form: string;
  /** Uses of `form`. */
  readonly count: number;
  /** Uses of any marked form of the key (GitLab, SSH). */
  readonly marked: number;
  /** Lower-case uses of the key in paragraphs, counted at any position. */
  readonly lower: number;
}

/**
 * The written form of a word: NFC-normalised, with one trailing 's or
 * right-quote 's removed (as `properNounKey` does), case kept.
 */
export function properNounForm(word: string): string {
  const text = word.normalize("NFC");
  const lower = text.toLowerCase();
  if (lower.endsWith("'s") || lower.endsWith("\u2019s")) {
    return text.slice(0, -2);
  }
  return text;
}

function isUpper(char: string): boolean {
  return char !== char.toLowerCase() && char === char.toUpperCase();
}

/**
 * A marked form has an upper-case letter after the first character of one of
 * its hyphen-separated parts: GitLab, SSH, iOS, GitLab-CI. A capitalised
 * hyphenated word (Self-Managed, Hyper-V) is not marked, as in `countableCase`.
 */
export function isMarkedForm(form: string): boolean {
  return form
    .split("-")
    .some((part) => Array.from(part).slice(1).some(isUpper));
}

/** A word with at least one letter and no upper-case letter. */
function isLowerWord(text: string): boolean {
  return text !== text.toUpperCase() && text === text.toLowerCase();
}

/** The form with the highest count; a tie goes to the form that sorts first. */
function mostUsedForm(
  forms: ReadonlyMap<string, number>,
): { readonly form: string; readonly count: number } | undefined {
  let best: { readonly form: string; readonly count: number } | undefined;
  for (const [form, count] of forms) {
    if (
      best === undefined ||
      count > best.count ||
      (count === best.count && form < best.form)
    ) {
      best = { form, count };
    }
  }
  return best;
}

interface WordCaseAndForms {
  readonly counts: ReadonlyMap<string, WordCaseCount>;
  readonly forms: ReadonlyMap<string, WordForm>;
}

const countsByDoc = new WeakMap<PreparedDoc, WordCaseAndForms>();

/**
 * Counts, per word key, how often a word is capitalised or lowercase in
 * the doc's paragraphs (start positions are not counted). Separately keeps
 * for each key its most used written form (at most one per key, at most
 * MAX_DOC_WORD_KEYS keys): a "capitalised" form (first letter only upper)
 * counts when not at a start position; a "marked" form (an upper-case
 * letter after the first) counts at any position.
 *
 * Counted once per doc object: later calls return the same maps. They are
 * read-only (typed so); never change them.
 */
export function countWordCaseAndForms(doc: PreparedDoc): WordCaseAndForms {
  let found = countsByDoc.get(doc);
  if (found === undefined) {
    found = countUncached(doc);
    countsByDoc.set(doc, found);
  }
  return found;
}

function countUncached(doc: PreparedDoc): WordCaseAndForms {
  const counts = new Map<string, WordCaseCount>();
  const formCounts = new Map<string, Map<string, number>>();
  const markedCounts = new Map<string, number>();
  function recordForm(text: string, wantMarked: boolean): void {
    const key = properNounKey(text);
    const form = properNounForm(text);
    // A form that does not map back to its key could never be saved.
    if (
      key.length > MAX_PROPER_NOUN_KEY_LENGTH ||
      form.length === 0 ||
      form.length > MAX_PROPER_NOUN_KEY_LENGTH ||
      properNounKey(form) !== key
    ) {
      return;
    }
    // The form decides its own kind, so what is stored always passes the
    // entry check, whichever walk found the word.
    const marked = isMarkedForm(form);
    if (marked !== wantMarked) return;
    let uses = formCounts.get(key);
    if (uses === undefined) {
      if (formCounts.size >= MAX_DOC_WORD_KEYS) return;
      uses = new Map();
      formCounts.set(key, uses);
    }
    uses.set(form, (uses.get(form) ?? 0) + 1);
    if (marked) markedCounts.set(key, (markedCounts.get(key) ?? 0) + 1);
  }
  for (const block of doc.blocks) {
    if (block.kind !== "paragraph") continue;
    for (const sentence of block.sentences) {
      for (const word of countableWords(sentence.tokens)) {
        if (word.atStart) continue;
        const key = properNounKey(word.text);
        if (key.length > MAX_PROPER_NOUN_KEY_LENGTH) continue;
        const before = counts.get(key);
        if (before === undefined && counts.size >= MAX_DOC_WORD_KEYS) continue;
        const upper = before?.upper ?? 0;
        const lower = before?.lower ?? 0;
        if (word.letterCase === "upper") {
          counts.set(key, { upper: upper + 1, lower });
          recordForm(word.text, false);
        } else {
          counts.set(key, { upper, lower: lower + 1 });
        }
      }
      for (const token of sentence.tokens) {
        if (token.kind === "word" && isMarkedForm(token.text)) {
          recordForm(token.text, true);
        }
      }
    }
  }
  // Lower-case uses of every key that has a form are counted here, by the
  // same word walk as the marked forms: countableWords skips minor words
  // such as "and".
  const lowerCounts = new Map<string, number>();
  if (formCounts.size > 0) {
    for (const block of doc.blocks) {
      if (block.kind !== "paragraph") continue;
      for (const sentence of block.sentences) {
        for (const token of sentence.tokens) {
          if (token.kind !== "word" || !isLowerWord(token.text)) continue;
          const key = properNounKey(token.text);
          if (formCounts.has(key)) {
            lowerCounts.set(key, (lowerCounts.get(key) ?? 0) + 1);
          }
        }
      }
    }
  }
  const forms = new Map<string, WordForm>();
  for (const [key, uses] of formCounts) {
    const best = mostUsedForm(uses);
    if (best !== undefined) {
      forms.set(key, {
        ...best,
        marked: markedCounts.get(key) ?? 0,
        lower: lowerCounts.get(key) ?? 0,
      });
    }
  }
  return { counts, forms };
}

/** Per word key, how often a word is capitalised or lowercase in the doc's paragraphs. */
export function countWordCase(
  doc: PreparedDoc,
): ReadonlyMap<string, WordCaseCount> {
  return countWordCaseAndForms(doc).counts;
}

/** Per word key, the doc's most used capitalised written form. */
export function countWordForms(
  doc: PreparedDoc,
): ReadonlyMap<string, WordForm> {
  return countWordCaseAndForms(doc).forms;
}

const pageNamesByDoc = new WeakMap<PreparedDoc, ReadonlySet<string>>();

/**
 * The keys this page itself capitalises (PAGE_NAME_MIN_USES times or more,
 * never at a start position) and never writes in lower case. Worked out once
 * per doc object; the set is read-only.
 */
export function pageNameKeys(doc: PreparedDoc): ReadonlySet<string> {
  let names = pageNamesByDoc.get(doc);
  if (names === undefined) {
    const found = new Set<string>();
    for (const [key, count] of countWordCaseAndForms(doc).counts) {
      if (count.upper >= PAGE_NAME_MIN_USES && count.lower === 0) {
        found.add(key);
      }
    }
    names = found;
    pageNamesByDoc.set(doc, names);
  }
  return names;
}

/** Adds up per-doc counts, and counts the docs where each word was capitalised. */
export function sumWordCase(
  perDoc: Iterable<ReadonlyMap<string, WordCaseCount>>,
): Map<string, WordCaseTotal> {
  const totals = new Map<string, WordCaseTotal>();
  for (const doc of perDoc) {
    for (const [key, count] of doc) {
      const before = totals.get(key);
      if (before === undefined && totals.size >= MAX_TOTAL_WORD_KEYS) continue;
      totals.set(key, {
        upper: (before?.upper ?? 0) + count.upper,
        lower: (before?.lower ?? 0) + count.lower,
        docs: (before?.docs ?? 0) + (count.upper > 0 ? 1 : 0),
      });
    }
  }
  return totals;
}

/** The keys that are almost always capitalised mid-sentence, in several docs. */
export function learnProperNouns(
  totals: ReadonlyMap<string, WordCaseTotal>,
): ReadonlySet<string> {
  const candidates: { key: string; upper: number }[] = [];
  for (const [key, total] of totals) {
    const uses = total.upper + total.lower;
    if (uses < PROPER_NOUN_MIN_USES) continue;
    if (total.upper / uses < PROPER_NOUN_MIN_SHARE) continue;
    if (total.docs < PROPER_NOUN_MIN_DOCS) continue;
    candidates.push({ key, upper: total.upper });
  }
  candidates.sort((a, b) => {
    if (a.upper !== b.upper) return b.upper - a.upper;
    if (a.key < b.key) return -1;
    return a.key > b.key ? 1 : 0;
  });
  return new Set(candidates.slice(0, MAX_PROPER_NOUNS).map((c) => c.key));
}

/**
 * How proper nouns are written. A key gets an entry when it is a learned
 * proper noun (form: the most used form over all docs) or when it has marked
 * forms (GitLab, SSH) in at least PROPER_NOUN_MIN_DOCS docs (form: the most
 * used marked form), and in both cases when the form is at least 2
 * characters long and the written uses (capitalised plus marked) make at
 * least PROPER_NOUN_MIN_SHARE of written plus lower-case uses, with
 * PROPER_NOUN_MIN_USES uses in all. The lower-case uses are the larger of
 * the word-case total and the form counter's own count (which also sees
 * minor words such as "and"). A tie between forms goes to the form that
 * sorts first. At most MAX_PROPER_NOUNS entries, keeping the keys with the
 * most uses (a tie goes to the key that sorts first); sorted by key.
 */
export function learnProperNounForms(
  perDoc: Iterable<ReadonlyMap<string, WordForm>>,
  properNouns: ReadonlySet<string>,
  totals: ReadonlyMap<string, WordCaseTotal>,
): Map<string, string> {
  interface Sums {
    readonly all: Map<string, number>;
    readonly markedForms: Map<string, number>;
    marked: number;
    lower: number;
    markedDocs: number;
  }
  const sums = new Map<string, Sums>();
  for (const doc of perDoc) {
    for (const [key, { form, count, marked, lower }] of doc) {
      let entry = sums.get(key);
      if (entry === undefined) {
        // Learned keys are always tracked; others stop at the total key cap.
        if (!properNouns.has(key) && sums.size >= MAX_TOTAL_WORD_KEYS) continue;
        entry = {
          all: new Map(),
          markedForms: new Map(),
          marked: 0,
          lower: 0,
          markedDocs: 0,
        };
        sums.set(key, entry);
      }
      entry.all.set(form, (entry.all.get(form) ?? 0) + count);
      if (isMarkedForm(form)) {
        entry.markedForms.set(form, (entry.markedForms.get(form) ?? 0) + count);
      }
      entry.marked += marked;
      entry.lower += lower;
      if (marked > 0) entry.markedDocs += 1;
    }
  }
  const chosen: { key: string; form: string; uses: number }[] = [];
  for (const [key, entry] of sums) {
    const total = totals.get(key);
    const learned = properNouns.has(key);
    // A non-learned key needs marked forms, in enough docs.
    if (!learned && entry.markedDocs < PROPER_NOUN_MIN_DOCS) continue;
    const best = mostUsedForm(learned ? entry.all : entry.markedForms);
    // A one-letter form (A, I) is an ordinary word.
    if (best === undefined || Array.from(best.form).length < 2) continue;
    const written = (total?.upper ?? 0) + entry.marked;
    // The lower-case uses of the word-case counter skip minor words; the form
    // counter's own count covers those. Either may be the smaller one.
    const lower = Math.max(total?.lower ?? 0, entry.lower);
    const uses = written + lower;
    if (uses < PROPER_NOUN_MIN_USES || written / uses < PROPER_NOUN_MIN_SHARE) {
      continue;
    }
    chosen.push({ key, form: best.form, uses: written });
  }
  chosen.sort((a, b) => {
    if (a.uses !== b.uses) return b.uses - a.uses;
    return a.key < b.key ? -1 : a.key > b.key ? 1 : 0;
  });
  const kept = chosen.slice(0, MAX_PROPER_NOUNS);
  kept.sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
  return new Map(kept.map((item) => [item.key, item.form]));
}
