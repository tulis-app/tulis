import type { Observation } from "../extract/observation.js";
import type { ConventionSettings } from "../report/build-report.js";
import { SECTIONS_DIMENSION, isReportOnly } from "../report/report-model.js";
import type { IndexCounts } from "../indexer/aggregate.js";
import { chosenTermFor } from "../terms/chosen-term.js";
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

/** The counts' verdict, with the team's chosen term when it has one. */
function decide(
  dimension: string,
  counts: IndexCounts,
  docType: string | undefined,
  settings: CheckSettings,
): CheckVerdict {
  const verdict = chooseVerdict(dimension, counts, docType, settings);
  const teamChoice = chosenTermFor(dimension, settings.confidence.groups);
  return teamChoice === undefined ? verdict : { ...verdict, teamChoice };
}

/** The value a page should use for this check, when there is one. */
function winnerOf(verdict: CheckVerdict): string | undefined {
  if (verdict.teamChoice !== undefined) return verdict.teamChoice;
  const { status, winner } = verdict.decision;
  return status === "convention" ? winner : undefined;
}

/**
 * Compares a page's observations with the repo's conventions. Each dimension
 * is decided once. A value that differs from the team's chosen term, or else
 * from a clear winner, is flagged; a dimension with no chosen term and no
 * clear convention or too few docs is listed instead.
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
        verdict: decide(observation.dimension, counts, docType, settings),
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
    if (verdict.teamChoice !== undefined) continue;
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
    const winner = winnerOf(verdict);
    if (winner !== undefined && observation.value !== winner) {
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
