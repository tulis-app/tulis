import type { Observation } from "../extract/observation.js";
import type { ConventionSettings } from "../report/build-report.js";
import { SECTIONS_DIMENSION, isReportOnly } from "../report/report-model.js";
import type { IndexCounts } from "../indexer/aggregate.js";
import { chooseVerdict } from "./choose-verdict.js";
import { scoreVerdict, type ConfidenceContext } from "./confidence.js";
import type {
  CheckFlag,
  CheckOutcome,
  CheckVerdict,
  UndecidedCheck,
} from "./check-model.js";

/** The convention settings, and what the confidence of each flag is scored with. */
export interface CheckSettings extends ConventionSettings {
  readonly confidence: ConfidenceContext;
}

interface DimensionGroup {
  readonly verdict: CheckVerdict;
  readonly observations: Observation[];
}

function compareDimensions(a: UndecidedCheck, b: UndecidedCheck): number {
  const left = a.verdict.dimension;
  const right = b.verdict.dimension;
  if (left < right) return -1;
  return left > right ? 1 : 0;
}

/**
 * Compares a page's observations with the repo's conventions. Each dimension
 * is decided once. A value that differs from a clear winner is flagged; a
 * dimension with no clear convention or too few docs is listed instead.
 */
export function checkObservations(
  observations: readonly Observation[],
  counts: IndexCounts,
  docType: string | undefined,
  settings: CheckSettings,
): CheckOutcome {
  const groups = new Map<string, DimensionGroup>();
  for (const observation of observations) {
    if (observation.dimension === SECTIONS_DIMENSION) continue;
    if (isReportOnly(observation.dimension)) continue;
    let group = groups.get(observation.dimension);
    if (group === undefined) {
      group = {
        verdict: chooseVerdict(
          observation.dimension,
          counts,
          docType,
          settings,
        ),
        observations: [],
      };
      groups.set(observation.dimension, group);
    }
    group.observations.push(observation);
  }

  const flags: CheckFlag[] = [];
  const noClearConvention: UndecidedCheck[] = [];
  const tooFewDocs: UndecidedCheck[] = [];
  for (const group of groups.values()) {
    const { verdict } = group;
    const status = verdict.decision.status;
    if (status === "no-clear-convention") {
      noClearConvention.push({ verdict, observations: group.observations });
    } else if (status === "too-few-docs") {
      tooFewDocs.push({ verdict, observations: group.observations });
    }
  }
  for (const observation of observations) {
    const group = groups.get(observation.dimension);
    if (group === undefined) continue;
    const { verdict } = group;
    const winner = verdict.decision.winner;
    if (
      verdict.decision.status === "convention" &&
      winner !== undefined &&
      observation.value !== winner
    ) {
      flags.push({
        observation,
        winner,
        verdict,
        confidence: scoreVerdict(verdict, settings.confidence),
      });
    }
  }
  noClearConvention.sort(compareDimensions);
  tooFewDocs.sort(compareDimensions);
  return { flags, noClearConvention, tooFewDocs };
}
