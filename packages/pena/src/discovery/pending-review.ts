import { checkVariants, rejectedKey } from "../config/check-variants.js";
import type { ConfirmedGroup } from "../config/edit-variants.js";
import {
  VARIANTS_FORMAT_VERSION,
  type RejectedGroup,
  type TeamVariants,
  type VariantGroup,
} from "../config/variants-types.js";
import { swapSpelling } from "../history/swap-words.js";
import { resolveVariantGroups } from "../terms/resolve-groups.js";
import { termKey } from "../terms/term-key.js";
import { inflectedForms } from "../terms/word-forms.js";
import type { PendingGroup, PendingGroups } from "./pending-types.js";

function writtenWords(group: VariantGroup): readonly string[] {
  return group.kind === "synonym" ? group.variants : [group.noun, group.verb];
}

/** The spellings a group in use takes: its words and their forms, in swap spelling. */
function swapSpellings(group: VariantGroup): string[] {
  return writtenWords(group).flatMap((text) => [
    swapSpelling(text),
    ...inflectedForms(text).map(swapSpelling),
  ]);
}

/** Key to the numbers of the groups that hold it. */
function indexBy(
  groups: readonly VariantGroup[],
  keysOf: (group: VariantGroup) => readonly string[],
): ReadonlyMap<string, readonly number[]> {
  const index = new Map<string, number[]>();
  groups.forEach((group, number) => {
    for (const key of keysOf(group)) {
      const numbers = index.get(key) ?? [];
      if (!numbers.includes(number)) numbers.push(number);
      index.set(key, numbers);
    }
  });
  return index;
}

function shareAGroup(
  index: ReadonlyMap<string, readonly number[]>,
  a: string,
  b: string,
): boolean {
  const first = index.get(a);
  const second = index.get(b);
  if (first === undefined || second === undefined) return false;
  return first.some((number) => second.includes(number));
}

/**
 * A settled-pair test built once for a list of groups and rejected entries,
 * so checking many pairs does not rebuild the indexes each time.
 */
export function createSettledPairCheck(
  groups: readonly VariantGroup[],
  rejected: readonly RejectedGroup[],
): (words: readonly [string, string]) => boolean {
  const bySpelling = indexBy(groups, swapSpellings);
  const byKey = indexBy(groups, (group) => writtenWords(group).map(termKey));
  const turnedDown = new Set<string>();
  for (const entry of rejected) {
    turnedDown.add(rejectedKey(entry.variants));
    turnedDown.add(rejectedKey(entry.variants.map(swapSpelling)));
  }
  return ([a, b]) =>
    termKey(a) === termKey(b) ||
    shareAGroup(bySpelling, swapSpelling(a), swapSpelling(b)) ||
    shareAGroup(byKey, termKey(a), termKey(b)) ||
    turnedDown.has(rejectedKey([a, b])) ||
    turnedDown.has(rejectedKey([swapSpelling(a), swapSpelling(b)]));
}

/**
 * True when a pair needs no suggestion: both words are one word to Tulis
 * (same spelling key), both are already in one group in use, or the pair was
 * turned down.
 */
export function isSettledPair(
  words: readonly [string, string],
  groups: readonly VariantGroup[],
  rejected: readonly RejectedGroup[],
): boolean {
  return createSettledPairCheck(groups, rejected)(words);
}

/**
 * True when variants.yaml can hold the pair as a word group: the same word
 * rules as the file check (length, no control or text-direction characters),
 * taken from checkVariants itself. The ID is a stand-in; IDs are checked
 * where they are made.
 */
export function canWritePair(words: readonly [string, string]): boolean {
  const checked = checkVariants({
    version: VARIANTS_FORMAT_VERSION,
    groups: [{ id: "pair", kind: "synonym", variants: [...words] }],
  });
  return checked.errors.length === 0 && checked.variants.groups.length === 1;
}

/**
 * The saved list without pairs settled since it was saved, without pairs variants.yaml can't hold, and without a
 * group whose ID a group in use has taken. Order and overLimit stay as saved.
 */
export function currentPendingGroups(
  pending: PendingGroups,
  groups: readonly VariantGroup[],
  rejected: readonly RejectedGroup[],
): PendingGroups {
  const isSettled = createSettledPairCheck(groups, rejected);
  const taken = new Set(groups.map((group) => group.id));
  return {
    groups: pending.groups.filter(
      (group) =>
        !taken.has(group.id) &&
        !isSettled(group.words) &&
        canWritePair(group.words),
    ),
    overLimit: pending.overLimit,
  };
}

/** The synonym group that accepting a pending group writes. */
export function toConfirmedGroup(group: PendingGroup): ConfirmedGroup {
  return {
    id: group.id,
    kind: "synonym",
    variants: [group.words[0], group.words[1]],
  };
}

/**
 * The shipped groups that stop being checked once this group is added to the
 * team's word groups, in seed order. Taken from resolveVariantGroups itself.
 */
export function seedGroupsSwitchedOff(
  seeds: readonly VariantGroup[],
  team: TeamVariants,
  added: ConfirmedGroup,
): readonly VariantGroup[] {
  const addedGroup: VariantGroup =
    added.kind === "synonym"
      ? { ...added, variants: [...added.variants], source: "discovered" }
      : { ...added, source: "discovered" };
  // A chosen term makes a new group object, which the comparison below would miss.
  const plain: TeamVariants = { ...team, seedPreferences: [] };
  const before = new Set(resolveVariantGroups(seeds, plain).groups);
  const after = new Set(
    resolveVariantGroups(seeds, {
      ...plain,
      groups: [...plain.groups, addedGroup],
    }).groups,
  );
  return seeds.filter((seed) => before.has(seed) && !after.has(seed));
}
