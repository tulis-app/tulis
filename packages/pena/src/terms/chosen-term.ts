import type { VariantGroup } from "../config/variants-types.js";
import { isPositionGroup } from "./term-position.js";

/** The group a word check belongs to, by the names the word extractors write. */
export function groupForDimension(
  dimension: string,
  groups: readonly VariantGroup[],
): VariantGroup | undefined {
  return groups.find((group) => {
    const base = "term." + group.id;
    if (group.kind === "synonym") {
      return (
        dimension === base ||
        dimension === base + ".before-noun" ||
        dimension === base + ".elsewhere"
      );
    }
    return dimension === base + ".verb" || dimension === base + ".noun";
  });
}

/**
 * The checks a group's chosen term covers, by dimension name; empty when it
 * has none. In a group with two habits, a hyphenated choice ("real-time") is
 * only about the use before a noun: "in real time" stays with the counts.
 */
export function chosenDimensions(group: VariantGroup): readonly string[] {
  if (group.kind !== "synonym" || group.preferred === undefined) {
    return [];
  }
  const base = "term." + group.id;
  if (!isPositionGroup(group)) {
    return [base];
  }
  return group.preferred.includes("-")
    ? [base + ".before-noun"]
    : [base + ".before-noun", base + ".elsewhere"];
}

/** The term the team chose for this word check, or undefined when the counts decide. */
export function chosenTermFor(
  dimension: string,
  groups: readonly VariantGroup[],
): string | undefined {
  const group = groupForDimension(dimension, groups);
  return group?.kind === "synonym" &&
    chosenDimensions(group).includes(dimension)
    ? group.preferred
    : undefined;
}
