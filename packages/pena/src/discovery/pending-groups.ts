import { rejectedKey } from "../config/check-variants.js";
import type { RejectedGroup, VariantGroup } from "../config/variants-types.js";
import type { CandidatePair, SwapEvidence } from "../history/history-model.js";
import {
  areWordForms,
  isSwapSide,
  onlySmallWords,
  swapSpelling,
} from "../history/swap-words.js";
import { inflectedForms } from "../terms/word-forms.js";
import { FIXED_WORD_SETS } from "./fixed-word-sets.js";
import {
  MAX_PENDING_GROUPS,
  MAX_TEMPLATE_VARIANT_EXAMPLES,
  MIN_PENDING_SWAP_COMMITS,
  MIN_PENDING_TEMPLATE_PAIRS,
  type PendingGroup,
  type PendingGroups,
  type PendingTemplateEvidence,
  type TemplateVariantExample,
  type TemplateVariantResult,
} from "./pending-types.js";
import { baseId, freeId } from "./review-ids.js";

export interface PendingGroupInput {
  readonly templates: TemplateVariantResult;
  /** Undefined when nothing usable is stored. */
  readonly candidates: readonly CandidatePair[] | undefined;
  readonly groups: readonly VariantGroup[];
  readonly rejected: readonly RejectedGroup[];
}

/** The evidence found so far for one word pair (words in swap spelling, sorted). */
interface Evidence {
  readonly words: readonly [string, string];
  templates: PendingTemplateEvidence | undefined;
  history: SwapEvidence | undefined;
}

/** Separator that cannot be in a swap spelling. */
const SEPARATOR = "\0";

function compareText(a: string, b: string): number {
  if (a < b) return -1;
  return a > b ? 1 : 0;
}

function pairKey(words: readonly [string, string]): string {
  return words[0] + SEPARATOR + words[1];
}

function copyHistory(evidence: SwapEvidence): SwapEvidence {
  return {
    directions: evidence.directions.map((d) => ({ ...d })),
    commits: evidence.commits,
    examples: evidence.examples.map((place) => ({ ...place })),
  };
}

/** Adds the template pairs to the evidence, one entry per word pair in swap spelling. */
function addTemplates(
  byPair: Map<string, Evidence>,
  templates: TemplateVariantResult,
): void {
  for (const pair of templates.pairs) {
    const a = swapSpelling(pair.words[0]);
    const b = swapSpelling(pair.words[1]);
    if (a === b) continue;
    const flipped = a > b;
    const words: readonly [string, string] = flipped ? [b, a] : [a, b];
    // The example's first template uses the first word of the sorted pair.
    const examples: TemplateVariantExample[] = pair.examples.map((example) =>
      flipped
        ? { first: example.second, second: example.first }
        : { first: example.first, second: example.second },
    );
    const key = pairKey(words);
    const known = byPair.get(key);
    const before = known?.templates;
    const merged: PendingTemplateEvidence = {
      templatePairs: (before?.templatePairs ?? 0) + pair.templatePairs,
      docs: (before?.docs ?? 0) + pair.docs,
      examples: [...(before?.examples ?? []), ...examples].slice(
        0,
        MAX_TEMPLATE_VARIANT_EXAMPLES,
      ),
    };
    if (known === undefined) {
      byPair.set(key, { words, templates: merged, history: undefined });
    } else {
      known.templates = merged;
    }
  }
}

function addHistory(
  byPair: Map<string, Evidence>,
  candidates: readonly CandidatePair[],
): void {
  for (const candidate of candidates) {
    const a = swapSpelling(candidate.words[0]);
    const b = swapSpelling(candidate.words[1]);
    if (a === b) continue;
    const words: readonly [string, string] = a < b ? [a, b] : [b, a];
    const key = pairKey(words);
    const known = byPair.get(key);
    if (known === undefined) {
      byPair.set(key, {
        words,
        templates: undefined,
        history: copyHistory(candidate),
      });
    } else {
      known.history ??= copyHistory(candidate);
    }
  }
}

/** Word to the numbers of the sets that hold it. */
function indexSets(
  sets: readonly (readonly string[])[],
): ReadonlyMap<string, readonly number[]> {
  const index = new Map<string, number[]>();
  sets.forEach((set, number) => {
    for (const word of set) {
      const spelling = swapSpelling(word);
      const numbers = index.get(spelling) ?? [];
      if (!numbers.includes(number)) numbers.push(number);
      index.set(spelling, numbers);
    }
  });
  return index;
}

/** The spellings a group in use takes: its variants and their forms. */
function groupSpellings(group: VariantGroup): string[] {
  const written =
    group.kind === "synonym" ? group.variants : [group.noun, group.verb];
  return written.flatMap((text) => [text, ...inflectedForms(text)]);
}

function shareASet(
  index: ReadonlyMap<string, readonly number[]>,
  a: string,
  b: string,
): boolean {
  const first = index.get(a);
  const second = index.get(b);
  if (first === undefined || second === undefined) return false;
  return first.some((number) => second.includes(number));
}

function rejectedKeys(rejected: readonly RejectedGroup[]): Set<string> {
  const keys = new Set<string>();
  for (const entry of rejected) {
    keys.add(rejectedKey(entry.variants));
    keys.add(rejectedKey(entry.variants.map(swapSpelling)));
  }
  return keys;
}

function isKept(evidence: Evidence): boolean {
  return (
    (evidence.templates?.templatePairs ?? 0) >= MIN_PENDING_TEMPLATE_PAIRS ||
    (evidence.history?.commits ?? 0) >= MIN_PENDING_SWAP_COMMITS
  );
}

function strength(evidence: Evidence): number {
  return (
    (evidence.templates?.templatePairs ?? 0) + (evidence.history?.commits ?? 0)
  );
}

function hasBoth(evidence: Evidence): boolean {
  return evidence.templates !== undefined && evidence.history !== undefined;
}

/** Both kinds of evidence first, then the strongest, then by words. */
function compareEvidence(a: Evidence, b: Evidence): number {
  return (
    Number(hasBoth(b)) - Number(hasBoth(a)) ||
    strength(b) - strength(a) ||
    compareText(a.words[0], b.words[0]) ||
    compareText(a.words[1], b.words[1])
  );
}

/**
 * Puts template pairs and swap candidates together into suggested groups,
 * leaving out pairs that are noise, already covered, or turned down. Pure.
 */
export function findPendingGroups(input: PendingGroupInput): PendingGroups {
  const byPair = new Map<string, Evidence>();
  addTemplates(byPair, input.templates);
  addHistory(byPair, input.candidates ?? []);

  const fixedIndex = indexSets(FIXED_WORD_SETS);
  const groupIndex = indexSets(input.groups.map(groupSpellings));
  const turnedDown = rejectedKeys(input.rejected);

  const kept: Evidence[] = [];
  for (const evidence of byPair.values()) {
    const [a, b] = evidence.words;
    if (
      !isKept(evidence) ||
      !isSwapSide(a) ||
      !isSwapSide(b) ||
      onlySmallWords(a) ||
      onlySmallWords(b) ||
      areWordForms(a, b) ||
      shareASet(fixedIndex, a, b) ||
      shareASet(groupIndex, a, b) ||
      turnedDown.has(rejectedKey([a, b]))
    ) {
      continue;
    }
    kept.push(evidence);
  }
  kept.sort(compareEvidence);

  const taken = new Set(input.groups.map((group) => group.id));
  const groups: PendingGroup[] = [];
  for (const evidence of kept.slice(0, MAX_PENDING_GROUPS)) {
    const joined = evidence.words.join("-");
    const id = freeId(baseId(joined, joined), taken);
    taken.add(id);
    groups.push({
      id,
      words: [evidence.words[0], evidence.words[1]],
      templates: evidence.templates,
      history: evidence.history,
    });
  }
  return {
    groups,
    overLimit: Math.max(kept.length - MAX_PENDING_GROUPS, 0),
  };
}
