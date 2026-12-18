import { writePendingGroups } from "../cache/pending-state.js";
import { createCacheKey } from "../cache/cache-key.js";
import { findCacheLocation } from "../cache/cache-location.js";
import { readHistoryState } from "../cache/history-state.js";
import { openCache } from "../cache/open-cache.js";
import type { TulisConfig } from "../config/config-types.js";
import type { RejectedGroup, VariantGroup } from "../config/variants-types.js";
import type { GitRunner } from "../git/git-runner.js";
import { usableHistoryState } from "../history/history-pass.js";
import type { TemplateCounts } from "../templates/template-types.js";
import { findTemplateVariants } from "../templates/template-variants.js";
import { findPendingGroups } from "./pending-groups.js";
import type { PendingGroups } from "./pending-types.js";

export interface PendingPassOptions {
  readonly runner: GitRunner;
  readonly config: TulisConfig;
  /** ResolvedGroups.groups, the same list buildIndex was given. */
  readonly groups: readonly VariantGroup[];
  /** The team's rejected word groups. */
  readonly rejected: readonly RejectedGroup[];
  /** The templates of the index that was just built. */
  readonly templates: TemplateCounts;
}

/**
 * Works out the suggested word groups from the index templates and the
 * stored history evidence, and saves them in the cache. History evidence
 * counts only when it was read with the current doc settings; with none, the
 * groups come from templates alone. Rejects with GitCommandError or
 * CacheError as the calls inside do; the stored file is never half written.
 */
export async function updatePendingGroups(
  options: PendingPassOptions,
): Promise<PendingGroups> {
  const { runner, config, groups, rejected, templates } = options;
  const cache = await openCache(
    await findCacheLocation(runner),
    createCacheKey(groups),
  );
  const history = usableHistoryState(await readHistoryState(cache), config);
  const pending = findPendingGroups({
    templates: findTemplateVariants(templates.repo),
    candidates: history?.swaps.candidates,
    groups,
    rejected,
  });
  await writePendingGroups(cache, pending);
  return pending;
}
