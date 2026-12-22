import { findListedWord } from "../config/check-variants.js";
import { addIssue, finishList } from "../config/issue-collector.js";
import type { IssueList } from "../config/issue-collector.js";
import type { TeamIssue } from "../config/team-issue.js";
import type {
  SeedPreference,
  TeamVariants,
  VariantGroup,
} from "../config/variants-types.js";
import { termKey } from "./term-key.js";

export interface ResolvedGroups {
  /** Frozen. Seeds in seed order (replaced in place by a team group with the same id, dropped when disabled or when a team group shares a word with it), then new team groups in file order. */
  readonly groups: readonly VariantGroup[];
  /** Disabled ids that match no seed group, in file order, no repeats. For a later typo warning. */
  readonly unmatchedDisabled: readonly string[];
  /** Chosen terms that can't be used: the word is not in the shipped group, or the group is a verb and noun pair. In file order, capped like other team file problems. */
  readonly preferenceErrors: readonly TeamIssue[];
  /** Ids of chosen terms with no shipped group in use to apply to, in file order. */
  readonly unusedPreferences: readonly string[];
}

function wordsOf(group: VariantGroup): readonly string[] {
  return group.kind === "synonym" ? group.variants : [group.noun, group.verb];
}

/** The shipped group with the chosen term, or what is wrong with the choice. */
function applyPreference(
  seed: VariantGroup,
  preference: SeedPreference,
): { group: VariantGroup } | { error: TeamIssue } {
  const { key, line } = preference;
  if (seed.kind === "verb-noun") {
    const message = `${key} is only for the "synonym" kind, and Tulis's built-in group with this id is a verb and noun pair.`;
    return { error: { key, line, message } };
  }
  const preferred = findListedWord(seed.variants, preference.preferred);
  if (preferred === undefined) {
    const words = seed.variants.map((word) => `"${word}"`).join(", ");
    const message = `${key} must be one of this group's words: ${words}.`;
    return { error: { key, line, message } };
  }
  return { group: Object.freeze({ ...seed, preferred }) };
}

/** The errors in the order the choices stand in the file, so a writer can fix it from top to bottom. */
function inFileOrder(
  preferences: readonly SeedPreference[],
  errorById: ReadonlyMap<string, TeamIssue>,
): TeamIssue[] {
  const list: IssueList = { kept: [], total: 0 };
  for (const { id } of preferences) {
    const error = errorById.get(id);
    if (error !== undefined) {
      addIssue(list, error);
    }
  }
  return finishList(list, "problems");
}

export function resolveVariantGroups(
  seeds: readonly VariantGroup[],
  team: TeamVariants,
): ResolvedGroups {
  const seedIds = new Set(seeds.map((group) => group.id));
  const teamById = new Map(team.groups.map((group) => [group.id, group]));
  const disabled = new Set(team.disabled);
  // A seed that shares any word with a team group is switched off, so a word
  // is never flagged twice. One Set, then one pass over the seeds.
  const teamKeys = new Set<string>();
  for (const group of team.groups) {
    for (const word of wordsOf(group)) {
      teamKeys.add(termKey(word));
    }
  }

  const preferences = new Map(
    team.seedPreferences.map((preference) => [preference.id, preference]),
  );
  const errorById = new Map<string, TeamIssue>();
  const usedPreferences = new Set<string>();

  const groups: VariantGroup[] = [];
  for (const seed of seeds) {
    if (disabled.has(seed.id)) {
      continue;
    }
    const replacement = teamById.get(seed.id);
    if (replacement !== undefined) {
      groups.push(replacement);
    } else if (!wordsOf(seed).some((word) => teamKeys.has(termKey(word)))) {
      const preference = preferences.get(seed.id);
      if (preference === undefined) {
        groups.push(seed);
        continue;
      }
      usedPreferences.add(seed.id);
      const applied = applyPreference(seed, preference);
      if ("error" in applied) {
        errorById.set(seed.id, applied.error);
        groups.push(seed);
      } else {
        groups.push(applied.group);
      }
    }
  }
  for (const group of team.groups) {
    if (!seedIds.has(group.id)) {
      groups.push(group);
    }
  }

  const unmatchedDisabled = [
    ...new Set(team.disabled.filter((id) => !seedIds.has(id))),
  ];
  const unusedPreferences = team.seedPreferences
    .map((preference) => preference.id)
    .filter((id) => !usedPreferences.has(id));
  const preferenceErrors = inFileOrder(team.seedPreferences, errorById);
  return {
    groups: Object.freeze(groups),
    unmatchedDisabled: Object.freeze(unmatchedDisabled),
    preferenceErrors: Object.freeze(preferenceErrors),
    unusedPreferences: Object.freeze(unusedPreferences),
  };
}
