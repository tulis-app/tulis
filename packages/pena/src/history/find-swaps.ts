import type { VariantGroup } from "../config/variants-types.js";
import { FUNCTION_WORDS, PARTICLES } from "../discovery/split-filter.js";
import { termKey } from "../terms/term-key.js";
import { inflectedForms, wordFormOf } from "../terms/word-forms.js";
import {
  MAX_CANDIDATE_PAIRS,
  MAX_SWAP_EXAMPLES,
  MAX_SWAP_WORDS,
} from "./history-model.js";
import type {
  CandidatePair,
  GroupSwaps,
  HistoryCommitEdits,
  SwapDirection,
  SwapEvidence,
  SwapPlace,
  SwapResult,
  WordChange,
} from "./history-model.js";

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
function swapSpelling(text: string): string {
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
function isSwapSide(side: string): boolean {
  if (side === "" || !SWAP_CHARACTERS.test(side) || !A_LETTER.test(side)) {
    return false;
  }
  return side.split(" ").length <= MAX_SWAP_WORDS;
}

/** Both sides are fit for a swap and they are not the same wording. */
function isSwap(before: string, after: string): boolean {
  return before !== after && isSwapSide(before) && isSwapSide(after);
}

function isEdgeWord(word: string): boolean {
  return FUNCTION_WORDS.has(word) || PARTICLES.has(word);
}

/**
 * Takes function words and particles off both ends of a side. A side that
 * would be left with nothing stays as it is.
 */
function trimEdges(side: string): string {
  const words = side.split(" ");
  let start = 0;
  let end = words.length;
  while (start < end && isEdgeWord(words[start] ?? "")) {
    start += 1;
  }
  while (end > start && isEdgeWord(words[end - 1] ?? "")) {
    end -= 1;
  }
  return start === end ? side : words.slice(start, end).join(" ");
}

function isSmallWord(word: string): boolean {
  return isEdgeWord(word) || EXTRA_SMALL_WORDS.has(word);
}

function onlySmallWords(side: string): boolean {
  return side.split(" ").every(isSmallWord);
}

/** One variant of a group, as written, with its place in the group. */
interface GroupEntry {
  readonly group: number;
  readonly entry: number;
}

interface Lookup {
  /** Swap spelling to the group entries that take that spelling. */
  readonly byText: ReadonlyMap<string, readonly GroupEntry[]>;
  /** Written variants of each group, by entry. */
  readonly written: readonly (readonly string[])[];
}

function groupVariants(group: VariantGroup): readonly string[] {
  return group.kind === "synonym" ? group.variants : [group.noun, group.verb];
}

function buildLookup(groups: readonly VariantGroup[]): Lookup {
  const byText = new Map<string, GroupEntry[]>();
  const written: (readonly string[])[] = [];
  groups.forEach((group, groupIndex) => {
    const variants = groupVariants(group);
    written.push(variants);
    variants.forEach((variant, entry) => {
      const spellings = new Set<string>();
      for (const text of [variant, ...inflectedForms(variant)]) {
        spellings.add(swapSpelling(text));
      }
      spellings.delete("");
      for (const spelling of spellings) {
        const list = byText.get(spelling);
        if (list === undefined) {
          byText.set(spelling, [{ group: groupIndex, entry }]);
        } else {
          list.push({ group: groupIndex, entry });
        }
      }
    });
  });
  return { byText, written };
}

/** A swap between two entries of one group. */
interface GroupMatch {
  readonly group: number;
  readonly from: number;
  readonly to: number;
}

/** The groups that have both sides, as different entries, once per group. */
function matchGroups(
  lookup: Lookup,
  before: string,
  after: string,
): GroupMatch[] {
  const lefts = lookup.byText.get(before);
  const rights = lookup.byText.get(after);
  if (lefts === undefined || rights === undefined) {
    return [];
  }
  // Two entries per group are enough to find one that differs from any other.
  const rightsByGroup = new Map<number, number[]>();
  for (const right of rights) {
    const entries = rightsByGroup.get(right.group);
    if (entries === undefined) {
      rightsByGroup.set(right.group, [right.entry]);
    } else if (entries.length < 2) {
      entries.push(right.entry);
    }
  }
  const matches: GroupMatch[] = [];
  const seen = new Set<number>();
  for (const left of lefts) {
    if (seen.has(left.group)) {
      continue;
    }
    const to = rightsByGroup.get(left.group)?.find((e) => e !== left.entry);
    if (to !== undefined) {
      seen.add(left.group);
      matches.push({ group: left.group, from: left.entry, to });
    }
  }
  return matches;
}

/** Counts for swaps in one direction, with the commit last counted. */
interface DirectionTally {
  readonly from: string;
  readonly to: string;
  swaps: number;
  commits: number;
  newestTime: number;
  lastCommit: string;
}

/** Counts for one group or pair. */
interface EvidenceTally {
  readonly directions: Map<string, DirectionTally>;
  commits: number;
  lastCommit: string;
  readonly examples: SwapPlace[];
}

function newTally(): EvidenceTally {
  return { directions: new Map(), commits: 0, lastCommit: "", examples: [] };
}

/** One swap found, with where and when. */
interface SwapSite {
  readonly place: SwapPlace;
  readonly time: number;
}

function sameSpot(a: SwapPlace, b: SwapPlace): boolean {
  return a.commit === b.commit && a.path === b.path && a.line === b.line;
}

function record(
  tally: EvidenceTally,
  directionKey: string,
  from: string,
  to: string,
  site: SwapSite,
): void {
  const { place, time } = site;
  let direction = tally.directions.get(directionKey);
  if (direction === undefined) {
    direction = {
      from,
      to,
      swaps: 0,
      commits: 0,
      newestTime: time,
      lastCommit: "",
    };
    tally.directions.set(directionKey, direction);
  }
  direction.swaps += 1;
  if (direction.lastCommit !== place.commit) {
    direction.lastCommit = place.commit;
    direction.commits += 1;
  }
  direction.newestTime = Math.max(direction.newestTime, time);
  if (tally.lastCommit !== place.commit) {
    tally.lastCommit = place.commit;
    tally.commits += 1;
  }
  if (
    tally.examples.length < MAX_SWAP_EXAMPLES &&
    !tally.examples.some((example) => sameSpot(example, place))
  ) {
    tally.examples.push(place);
  }
}

/** Code unit order, never a locale. */
function compareText(a: string, b: string): number {
  if (a < b) {
    return -1;
  }
  return a > b ? 1 : 0;
}

function finishDirections(tally: EvidenceTally): SwapDirection[] {
  const directions: SwapDirection[] = [];
  for (const d of tally.directions.values()) {
    directions.push({
      from: d.from,
      to: d.to,
      swaps: d.swaps,
      commits: d.commits,
      newestTime: d.newestTime,
    });
  }
  return directions.sort(
    (a, b) =>
      b.swaps - a.swaps ||
      compareText(a.from, b.from) ||
      compareText(a.to, b.to),
  );
}

function finishEvidence(tally: EvidenceTally): SwapEvidence {
  return {
    directions: finishDirections(tally),
    commits: tally.commits,
    examples: tally.examples,
  };
}

function totalSwaps(evidence: SwapEvidence): number {
  return evidence.directions.reduce((sum, d) => sum + d.swaps, 0);
}

/** Both sides are forms of one word ("click" and "clicks"), not just respelled. */
function areWordForms(a: string, b: string): boolean {
  if (termKey(a) === termKey(b)) {
    return false;
  }
  return wordFormOf(a, b) !== undefined || wordFormOf(b, a) !== undefined;
}

/**
 * Whether two changes side by side, joined, are one swap: they match a group
 * as they are, or differ only in spaces, hyphens and case.
 */
function joinsAsOne(lookup: Lookup, before: string, after: string): boolean {
  if (!isSwap(before, after)) {
    return false;
  }
  return (
    matchGroups(lookup, before, after).length > 0 ||
    termKey(before) === termKey(after)
  );
}

function joinSides(first: string, second: string): string {
  return second === "" ? first : first === "" ? second : first + " " + second;
}

/** Separator that cannot be in a swap spelling. */
const PAIR_SEPARATOR = "\0";

class SwapCollector {
  readonly groupTallies = new Map<number, EvidenceTally>();
  readonly pairTallies = new Map<string, EvidenceTally>();
  pairsOverLimit = 0;
  inCode = 0;

  constructor(
    private readonly lookup: Lookup,
    private readonly maxPairs: number,
  ) {}

  /** Handles the changes of one doc in one commit. */
  addChanges(
    changes: readonly WordChange[],
    path: string,
    commitId: string,
    time: number,
  ): void {
    let i = 0;
    while (i < changes.length) {
      const change = changes[i];
      if (change === undefined) {
        break;
      }
      if (change.inCode) {
        this.inCode += 1;
        i += 1;
        continue;
      }
      const site: SwapSite = {
        place: { commit: commitId, path, line: change.line },
        time,
      };
      const next = changes[i + 1];
      if (next?.nextToPrevious === true && !next.inCode) {
        const before = swapSpelling(joinSides(change.before, next.before));
        const after = swapSpelling(joinSides(change.after, next.after));
        if (joinsAsOne(this.lookup, before, after)) {
          this.addSwap(before, after, site);
          i += 2;
          continue;
        }
      }
      this.addSwap(
        swapSpelling(change.before),
        swapSpelling(change.after),
        site,
      );
      i += 1;
    }
  }

  private addSwap(before: string, after: string, site: SwapSite): void {
    if (!isSwap(before, after)) {
      return;
    }
    if (this.addToGroups(before, after, site)) {
      return;
    }
    if (termKey(before) === termKey(after)) {
      // A respelling ("set up" and "setup") must keep its particle.
      this.addToPair(before, after, site);
      return;
    }
    const trimmedBefore = trimEdges(before);
    const trimmedAfter = trimEdges(after);
    if (
      (trimmedBefore !== before || trimmedAfter !== after) &&
      isSwap(trimmedBefore, trimmedAfter) &&
      this.addToGroups(trimmedBefore, trimmedAfter, site)
    ) {
      return;
    }
    this.addToPair(trimmedBefore, trimmedAfter, site);
  }

  private addToGroups(before: string, after: string, site: SwapSite): boolean {
    const matches = matchGroups(this.lookup, before, after);
    for (const match of matches) {
      let tally = this.groupTallies.get(match.group);
      if (tally === undefined) {
        tally = newTally();
        this.groupTallies.set(match.group, tally);
      }
      const variants = this.lookup.written[match.group] ?? [];
      record(
        tally,
        String(match.from) + ":" + String(match.to),
        variants[match.from] ?? "",
        variants[match.to] ?? "",
        site,
      );
    }
    return matches.length > 0;
  }

  private addToPair(before: string, after: string, site: SwapSite): void {
    if (
      !isSwap(before, after) ||
      onlySmallWords(before) ||
      onlySmallWords(after) ||
      areWordForms(before, after)
    ) {
      return;
    }
    const sorted = before < after;
    const first = sorted ? before : after;
    const second = sorted ? after : before;
    const key = first + PAIR_SEPARATOR + second;
    let tally = this.pairTallies.get(key);
    if (tally === undefined) {
      if (this.pairTallies.size >= this.maxPairs) {
        this.pairsOverLimit += 1;
        return;
      }
      tally = newTally();
      this.pairTallies.set(key, tally);
    }
    record(tally, before, before, after, site);
  }
}

/**
 * Same as findSwaps with the number of candidate pairs to keep given. Exists
 * so tests can reach the limit without making thousands of pairs.
 */
export function findSwapsWithLimit(
  commits: readonly HistoryCommitEdits[],
  groups: readonly VariantGroup[],
  maxPairs: number,
): SwapResult {
  const collector = new SwapCollector(buildLookup(groups), maxPairs);
  for (const { commit, edits } of commits) {
    for (const edit of edits) {
      collector.addChanges(edit.changes, edit.path, commit.id, commit.time);
    }
  }

  const groupResults: GroupSwaps[] = [];
  groups.forEach((group, index) => {
    const tally = collector.groupTallies.get(index);
    if (tally !== undefined) {
      groupResults.push({ groupId: group.id, ...finishEvidence(tally) });
    }
  });

  const candidates: CandidatePair[] = [];
  for (const [key, tally] of collector.pairTallies) {
    const split = key.indexOf(PAIR_SEPARATOR);
    candidates.push({
      words: [key.slice(0, split), key.slice(split + 1)],
      ...finishEvidence(tally),
    });
  }
  const swapCounts = new Map<CandidatePair, number>();
  for (const pair of candidates) {
    swapCounts.set(pair, totalSwaps(pair));
  }
  candidates.sort(
    (a, b) =>
      b.commits - a.commits ||
      (swapCounts.get(b) ?? 0) - (swapCounts.get(a) ?? 0) ||
      compareText(a.words[0], b.words[0]) ||
      compareText(a.words[1], b.words[1]),
  );

  return {
    groups: groupResults,
    candidates,
    pairsOverLimit: collector.pairsOverLimit,
    inCode: collector.inCode,
  };
}

/**
 * Finds the short replacements editors made in the given commits: swaps
 * between variants of a known group, and new candidate pairs. Pure.
 */
export function findSwaps(
  commits: readonly HistoryCommitEdits[],
  groups: readonly VariantGroup[],
): SwapResult {
  return findSwapsWithLimit(commits, groups, MAX_CANDIDATE_PAIRS);
}
