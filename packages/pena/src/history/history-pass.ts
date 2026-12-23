import { createHash } from "node:crypto";
import { createCacheKey } from "../cache/cache-key.js";
import { findCacheLocation } from "../cache/cache-location.js";
import {
  readHistoryState,
  writeHistoryState,
  type HistoryState,
} from "../cache/history-state.js";
import { openCache } from "../cache/open-cache.js";
import type { TulisConfig } from "../config/config-types.js";
import type { VariantGroup } from "../config/variants-types.js";
import { detectCloneKind } from "../git/clone-kind.js";
import type { GitRunner } from "../git/git-runner.js";
import { createDocSelector } from "../indexer/list-docs.js";
import { findSwaps } from "./find-swaps.js";
import type { SwapEvidence, SwapResult } from "./history-model.js";
import { mergeSwapResults } from "./merge-swaps.js";
import { readHistory } from "./read-history.js";

export interface HistoryPassOptions {
  readonly runner: GitRunner;
  readonly config: TulisConfig;
  /** ResolvedGroups.groups, the same list buildIndex was given. */
  readonly groups: readonly VariantGroup[];
  /** Full object ID of the prod commit buildIndex resolved. */
  readonly prodCommit: string;
}

export type HistorySkipReason = "shallow-clone" | "partial-clone";

export type HistoryPassResult =
  | { readonly kind: "skipped"; readonly reason: HistorySkipReason }
  | {
      readonly kind: "read";
      /** True when the pass carried on from a stored pass; false when it read from the newest commits. */
      readonly continued: boolean;
      /** Commits listed in this pass, left-out ones included. */
      readonly commitsListed: number;
      /** True when historyMaxCommits was reached, so older commits were not read. */
      readonly reachedLimit: boolean;
      /** Swaps between variants of known groups found in this pass (sum of every direction's swaps). */
      readonly groupSwaps: number;
      /** Candidate pairs found in this pass. */
      readonly otherPairs: number;
      /** All the stored evidence after this pass, merged when it continued. */
      readonly swaps: SwapResult;
    };

/**
 * Hash of the settings that decide which paths are docs. Only those count:
 * a change to them changes which edits the evidence holds.
 */
export function docSettingsHash(config: TulisConfig): string {
  const text = JSON.stringify({
    version: 1,
    include: config.include,
    exclude: config.exclude,
    defaultExcludes: config.defaultExcludes,
  });
  return createHash("sha256").update(text).digest("hex");
}

/** The stored state when it was read with the current doc settings, else undefined. */
export function usableHistoryState(
  stored: HistoryState | undefined,
  config: TulisConfig,
): HistoryState | undefined {
  return stored !== undefined &&
    stored.docSettingsHash === docSettingsHash(config)
    ? stored
    : undefined;
}

function countSwaps(evidence: SwapEvidence): number {
  return evidence.directions.reduce((sum, d) => sum + d.swaps, 0);
}

/**
 * Runs one history pass and stores its evidence. Rejects with GitCommandError,
 * CacheError or GlobError as the calls inside do; the stored state is never
 * half written.
 */
export async function runHistoryPass(
  options: HistoryPassOptions,
): Promise<HistoryPassResult> {
  const { runner, config, groups, prodCommit } = options;

  const kind = await detectCloneKind(runner);
  if (kind.shallow) {
    return { kind: "skipped", reason: "shallow-clone" };
  }
  if (kind.partial) {
    return { kind: "skipped", reason: "partial-clone" };
  }

  const cache = await openCache(
    await findCacheLocation(runner),
    createCacheKey(groups),
  );
  const settingsHash = docSettingsHash(config);
  const usable = usableHistoryState(await readHistoryState(cache), config);

  const docSyntax = createDocSelector(config);
  const read = await readHistory({
    runner,
    prodCommit,
    isDoc: (path) => docSyntax(path) !== undefined,
    maxCommits: config.tuning.historyMaxCommits,
    bulkCommitMaxFiles: config.tuning.bulkCommitMaxFiles,
    maxBlobBytes: config.maxFileSize,
    ...(usable === undefined ? {} : { sinceCommit: usable.lastCommit }),
  });

  const found = findSwaps(read.commits, groups);
  const continued = usable !== undefined && read.startedAfter !== undefined;
  const swaps = continued
    ? mergeSwapResults(
        usable.swaps,
        found,
        groups.map((group) => group.id),
      )
    : found;

  if (!(continued && read.readUpTo === usable.lastCommit)) {
    await writeHistoryState(cache, {
      lastCommit: read.readUpTo,
      docSettingsHash: settingsHash,
      swaps,
    });
  }

  return {
    kind: "read",
    continued,
    commitsListed: read.commits.length + read.skippedCommits.length,
    reachedLimit: read.reachedLimit,
    groupSwaps: found.groups.reduce((sum, g) => sum + countSwaps(g), 0),
    otherPairs: found.candidates.length,
    swaps,
  };
}
