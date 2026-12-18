import {
  MAX_TEMPLATES_PER_SLOT,
  MAX_TEMPLATE_VARIANT_EXAMPLES,
  MAX_TEMPLATE_VARIANT_PAIRS,
  MAX_TEMPLATE_VARIANT_WORDS,
  type TemplateVariantExample,
  type TemplateVariantPair,
  type TemplateVariantResult,
} from "../discovery/pending-types.js";
import type { TemplateCount } from "./template-types.js";
import { isPlaceholderKey, templateWords } from "./template-words.js";

const MIN_WORDS = 3;

/** A template that takes part: its word keys and doc count. */
interface Candidate {
  readonly hash: string;
  readonly text: string;
  readonly docs: number;
  readonly keys: readonly string[];
}

/** One template pair that differs in one word, seen from the pair's side. */
interface PairExample extends TemplateVariantExample {
  /** The smaller doc count of the two templates. */
  readonly docs: number;
}

/** What is known so far about one word pair. */
interface PairTally {
  readonly words: readonly [string, string];
  templatePairs: number;
  docs: number;
  examples: PairExample[];
}

/** The limits, so tests can reach the pair cap without making thousands of pairs. */
export interface TemplateVariantLimits {
  readonly maxPairs: number;
}

/** Code unit order, never a locale. */
function compareText(a: string, b: string): number {
  if (a < b) return -1;
  return a > b ? 1 : 0;
}

/** True for letters, marks, "-" and "'" only, starting and ending with a letter. Linear. */
function isRealWord(key: string): boolean {
  if (isPlaceholderKey(key)) return false;
  const characters = Array.from(key);
  const first = characters[0];
  const last = characters[characters.length - 1];
  if (first === undefined || last === undefined) return false;
  if (!/^\p{L}$/u.test(first) || !/^\p{L}$/u.test(last)) return false;
  return characters.every((character) => /^[\p{L}\p{M}'-]$/u.test(character));
}

/** Most docs first, then hash, so every cut and example is the same on every run. */
function compareCandidates(a: Candidate, b: Candidate): number {
  return b.docs - a.docs || compareText(a.hash, b.hash);
}

function candidatesOf(
  templates: ReadonlyMap<string, TemplateCount>,
): Candidate[] {
  const candidates: Candidate[] = [];
  for (const [hash, count] of templates) {
    const keys = templateWords(count.text);
    if (keys.length >= MIN_WORDS && keys.length <= MAX_TEMPLATE_VARIANT_WORDS) {
      candidates.push({ hash, text: count.text, docs: count.docs, keys });
    }
  }
  return candidates.sort(compareCandidates);
}

/** What is known about one word key, worked out once. */
interface KeyInfo {
  /** The key's number in order of first sight, so a slot is built from numbers, not words. */
  readonly id: number;
  readonly isWord: boolean;
}

function keyInfo(infos: Map<string, KeyInfo>, key: string): KeyInfo {
  let info = infos.get(key);
  if (info === undefined) {
    info = { id: infos.size, isWord: isRealWord(key) };
    infos.set(key, info);
  }
  return info;
}

/** Gives each distinct string a number, in order of first sight. */
function numberOf(numbers: Map<string, number>, text: string): number {
  let number = numbers.get(text);
  if (number === undefined) {
    number = numbers.size;
    numbers.set(text, number);
  }
  return number;
}

/**
 * The slot of a template at every position: the position plus every other
 * key. The keys before the position and the keys after it are each given a
 * number (one step per key, so the work per template is linear), and the slot
 * is the position and those two numbers. Two different key lists never give
 * one slot.
 */
function slotKeys(
  ids: readonly number[],
  numbers: {
    readonly before: Map<string, number>;
    readonly after: Map<string, number>;
  },
): string[] {
  const count = ids.length;
  // before[i] names the keys 0..i-1, after[i] names the keys i..count-1.
  const before: number[] = [0];
  for (let i = 0; i < count; i += 1) {
    const step = String(before[i]) + ":" + String(ids[i]);
    before.push(numberOf(numbers.before, step) + 1);
  }
  const after: number[] = new Array<number>(count + 1).fill(0);
  for (let i = count - 1; i >= 0; i -= 1) {
    const step = String(ids[i]) + ":" + String(after[i + 1]);
    after[i] = numberOf(numbers.after, step) + 1;
  }
  return ids.map(
    (_, i) => String(i) + "/" + String(before[i]) + "/" + String(after[i + 1]),
  );
}

function compareExamples(a: PairExample, b: PairExample): number {
  return (
    b.docs - a.docs ||
    compareText(a.first, b.first) ||
    compareText(a.second, b.second)
  );
}

class VariantCollector {
  readonly tallies = new Map<string, PairTally>();
  pairsOverLimit = 0;

  constructor(private readonly maxPairs: number) {}

  /** Records that two templates differ only in one word each (already known to be real, different words). */
  add(older: Candidate, newer: Candidate, position: number): void {
    const wordA = older.keys[position] ?? "";
    const wordB = newer.keys[position] ?? "";
    const aFirst = compareText(wordA, wordB) < 0;
    const words: readonly [string, string] = aFirst
      ? [wordA, wordB]
      : [wordB, wordA];
    const key = words[0] + "\0" + words[1];
    let tally = this.tallies.get(key);
    if (tally === undefined) {
      if (this.tallies.size >= this.maxPairs) {
        this.pairsOverLimit += 1;
        return;
      }
      tally = { words, templatePairs: 0, docs: 0, examples: [] };
      this.tallies.set(key, tally);
    }
    const docs = Math.min(older.docs, newer.docs);
    tally.templatePairs += 1;
    tally.docs += docs;
    const example: PairExample = {
      first: aFirst ? older.text : newer.text,
      second: aFirst ? newer.text : older.text,
      docs,
    };
    const weakest = tally.examples[MAX_TEMPLATE_VARIANT_EXAMPLES - 1];
    // Most pairs are weaker than the kept examples: skip sorting for them.
    if (weakest !== undefined && compareExamples(example, weakest) >= 0) {
      return;
    }
    tally.examples.push(example);
    tally.examples.sort(compareExamples);
    tally.examples.length = Math.min(
      tally.examples.length,
      MAX_TEMPLATE_VARIANT_EXAMPLES,
    );
  }
}

function finish(tally: PairTally): TemplateVariantPair {
  return {
    words: [tally.words[0], tally.words[1]],
    templatePairs: tally.templatePairs,
    docs: tally.docs,
    examples: tally.examples.map(({ first, second }) => ({ first, second })),
  };
}

/** Same as findTemplateVariants with the pair cap given. Exists so tests can reach the cap. */
export function findTemplateVariantsWithLimits(
  templates: ReadonlyMap<string, TemplateCount>,
  limits: TemplateVariantLimits,
): TemplateVariantResult {
  const collector = new VariantCollector(limits.maxPairs);
  const slots = new Map<string, Candidate[]>();
  const infos = new Map<string, KeyInfo>();
  const numbers = {
    before: new Map<string, number>(),
    after: new Map<string, number>(),
  };
  let slotOverflow = 0;
  for (const candidate of candidatesOf(templates)) {
    const known = candidate.keys.map((key) => keyInfo(infos, key));
    const slotNames = slotKeys(
      known.map((info) => info.id),
      numbers,
    );
    for (let position = 0; position < candidate.keys.length; position += 1) {
      const word = candidate.keys[position] ?? "";
      // A position that holds a placeholder, digits or symbols never pairs,
      // so it doesn't take a place in a slot.
      if (known[position]?.isWord !== true) continue;
      const key = slotNames[position] ?? "";
      const members = slots.get(key) ?? [];
      if (members.length >= MAX_TEMPLATES_PER_SLOT) {
        slotOverflow += 1;
        continue;
      }
      for (const member of members) {
        const other = member.keys[position] ?? "";
        if (other !== word) {
          collector.add(member, candidate, position);
        }
      }
      members.push(candidate);
      slots.set(key, members);
    }
  }
  const pairs = [...collector.tallies.values()].map(finish);
  pairs.sort(
    (a, b) =>
      b.templatePairs - a.templatePairs ||
      b.docs - a.docs ||
      compareText(a.words[0], b.words[0]) ||
      compareText(a.words[1], b.words[1]),
  );
  return { pairs, pairsOverLimit: collector.pairsOverLimit, slotOverflow };
}

/**
 * Finds word pairs that common templates use in the same place with every
 * other word the same ("Click the {UI} button." and "Select the {UI}
 * button." give click and select). Pure and deterministic.
 */
export function findTemplateVariants(
  templates: ReadonlyMap<string, TemplateCount>,
): TemplateVariantResult {
  return findTemplateVariantsWithLimits(templates, {
    maxPairs: MAX_TEMPLATE_VARIANT_PAIRS,
  });
}
