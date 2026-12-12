import type { TeamVariants, VariantGroup } from "../config/variants-types.js";

import { termKey } from "./term-key.js";

export interface ResolvedGroups {
  /** Frozen. Seeds in seed order (replaced in place by a team group with the same id, dropped when disabled or when a team group shares a word with it), then new team groups in file order. */
  readonly groups: readonly VariantGroup[];
  /** Disabled ids that match no seed group, in file order, no repeats. For a later typo warning. */
  readonly unmatchedDisabled: readonly string[];
}

function wordsOf(group: VariantGroup): readonly string[] {
  return group.kind === "synonym" ? group.variants : [group.noun, group.verb];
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

  const groups: VariantGroup[] = [];
  for (const seed of seeds) {
    if (disabled.has(seed.id)) {
      continue;
    }
    const replacement = teamById.get(seed.id);
    if (replacement !== undefined) {
      groups.push(replacement);
    } else if (!wordsOf(seed).some((word) => teamKeys.has(termKey(word)))) {
      groups.push(seed);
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
  return {
    groups: Object.freeze(groups),
    unmatchedDisabled: Object.freeze(unmatchedDisabled),
  };
}
