export const VARIANTS_FORMAT_VERSION = 1;

/**
 * "team" when the group has no `source` key. "seed" is only for groups from
 * the shipped seed list; checkVariants never produces it.
 */
export type VariantSource = "seed" | "team" | "discovered";

/** A group of words that mean the same thing. */
export interface SynonymGroup {
  readonly id: string;
  readonly kind: "synonym";
  readonly variants: readonly string[];
  readonly source: VariantSource;
  /** The word the team chose; always spelled exactly as in `variants`. Never set on shipped groups as they ship. */
  readonly preferred?: string;
}

/** A verb and the noun that goes with it, for example "log in" and "login". */
export interface VerbNounGroup {
  readonly id: string;
  readonly kind: "verb-noun";
  readonly noun: string;
  readonly verb: string;
  readonly source: VariantSource;
}

export type VariantGroup = SynonymGroup | VerbNounGroup;

/** Words of a discovered group the team said no to. */
export interface RejectedGroup {
  readonly variants: readonly string[];
}

/** A chosen term for a shipped group: an entry with only an id and `preferred`. */
export interface SeedPreference {
  readonly id: string;
  /** Trimmed, as written in the file. */
  readonly preferred: string;
  /** Where `preferred` stands in the file, for an error found later. */
  readonly key: string;
  readonly line: number | undefined;
}

export interface TeamVariants {
  /** Enabled team groups, in file order. A group whose ID matches a built-in group replaces it. */
  readonly groups: readonly VariantGroup[];
  /** IDs of entries with `enabled: false` (built-in or team groups switched off), in file order. */
  readonly disabled: readonly string[];
  readonly rejected: readonly RejectedGroup[];
  /** Chosen terms for shipped groups, in file order. */
  readonly seedPreferences: readonly SeedPreference[];
}

export const EMPTY_TEAM_VARIANTS: TeamVariants = Object.freeze({
  groups: Object.freeze([]),
  disabled: Object.freeze([]),
  rejected: Object.freeze([]),
  seedPreferences: Object.freeze([]),
});
