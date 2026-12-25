import { loadConfig } from "../config/load-config.js";
import { VARIANTS_FILE, loadVariants } from "../config/load-variants.js";
import { TeamFileUseError } from "../config/team-issue.js";
import type { TulisConfig } from "../config/config-types.js";
import type { TeamVariants, VariantGroup } from "../config/variants-types.js";
import { resolveVariantGroups } from "../terms/resolve-groups.js";
import { loadSeedGroups } from "../terms/seed-groups.js";

/** A repo's team files, loaded and merged with what Tulis ships. */
export interface TeamSetup {
  readonly config: TulisConfig;
  /** The shipped word groups merged with the team's own. */
  readonly groups: readonly VariantGroup[];
  /** The shipped word groups. */
  readonly seeds: readonly VariantGroup[];
  /** The team's own word groups file, as loaded. */
  readonly team: TeamVariants;
  /** Config file warnings, then word group file warnings. */
  readonly warnings: readonly string[];
  readonly unmatchedDisabled: readonly string[];
  readonly unusedPreferences: readonly string[];
}

/**
 * Loads config, team word groups and shipped word groups, so that every way of
 * running Tulis reads a repo alike. Throws TeamFileUseError when a team file
 * can't be used.
 */
export async function loadTeamSetup(repoRoot: string): Promise<TeamSetup> {
  const loadedConfig = await loadConfig(repoRoot);
  const loadedVariants = await loadVariants(repoRoot);
  const seeds = await loadSeedGroups();
  const resolved = resolveVariantGroups(seeds, loadedVariants.variants);
  // A newer version may allow choices this one doesn't know, so no refusal.
  if (
    resolved.preferenceErrors.length > 0 &&
    !loadedVariants.fromNewerVersion
  ) {
    throw new TeamFileUseError(VARIANTS_FILE, resolved.preferenceErrors);
  }
  return {
    config: loadedConfig.config,
    groups: resolved.groups,
    seeds,
    team: loadedVariants.variants,
    warnings: [...loadedConfig.warnings, ...loadedVariants.warnings],
    unmatchedDisabled: resolved.unmatchedDisabled,
    unusedPreferences: resolved.unusedPreferences,
  };
}
