import type { TulisConfig } from "../config/config-types.js";
import type { VariantGroup } from "../config/variants-types.js";
import { readCommitDate } from "../git/commit-date.js";
import type { GitRunner } from "../git/git-runner.js";
import type { BuiltIndex } from "../indexer/build-index.js";
import {
  attachEvidence,
  buildHouseStyleReport,
  listEvidenceRequests,
} from "./build-report.js";
import { collectEvidence } from "./collect-evidence.js";
import type { HouseStyleReport } from "./report-model.js";

export interface CreateReportOptions {
  readonly runner: GitRunner;
  /** The same groups buildIndex was given. */
  readonly groups: readonly VariantGroup[];
  readonly index: BuiltIndex;
  readonly config: TulisConfig;
}

/** Builds the report from the index counts and fills in evidence from the cache. */
export async function createHouseStyleReport(
  options: CreateReportOptions,
): Promise<HouseStyleReport> {
  const { runner, groups, index, config } = options;
  const committedAt = await readCommitDate(runner, index.prod.commit);
  const report = buildHouseStyleReport(index, config, committedAt, groups);
  const collected = await collectEvidence({
    runner,
    groups,
    index,
    requests: listEvidenceRequests(report),
  });
  return attachEvidence(report, collected);
}
