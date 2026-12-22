import type { VariantGroup } from "../config/variants-types.js";
import type { IndexCounts, ScopeCounts } from "../indexer/aggregate.js";
import { chosenDimensions } from "../terms/chosen-term.js";
import { decideDimension, type ConventionSettings } from "./build-report.js";
import type { TeamTerm, TeamTermPlace } from "./report-model.js";

/** What the counts alone would say about a chosen term for one check. */
type CountsSay = "agrees" | "silent" | "against";

function countsSay(
  scope: ScopeCounts,
  dimension: string,
  term: string,
  settings: ConventionSettings,
): CountsSay {
  const values = scope.dimensions.get(dimension);
  if (values === undefined) return "silent";
  const { status, winner } = decideDimension(
    dimension,
    values,
    settings,
    scope.dimensionDocs.get(dimension) ?? 0,
  );
  if (status === "too-few-docs") return "silent";
  return winner === term ? "agrees" : "against";
}

/**
 * True when the counts alone would give the same result as the chosen term.
 * The page check decides per doc type first, then the whole repo, so both
 * must be safe. The repo must reach the term for at least one check and go
 * against it for none; no doc type may go against it either. Anything else
 * could bring back flags against the chosen term, or stop the check, once the
 * line is gone.
 */
function isSettled(
  counts: IndexCounts,
  dimensions: readonly string[],
  term: string,
  settings: ConventionSettings,
): boolean {
  const repo = dimensions.map((dimension) =>
    countsSay(counts.repo, dimension, term, settings),
  );
  return (
    repo.includes("agrees") &&
    !repo.includes("against") &&
    [...counts.docTypes.values()].every((docType) =>
      dimensions.every(
        (dimension) =>
          countsSay(docType, dimension, term, settings) !== "against",
      ),
    )
  );
}

/** The terms the team chose, in the order of the groups, with how far the docs use them. */
export function buildTeamTerms(
  counts: IndexCounts,
  groups: readonly VariantGroup[],
  settings: ConventionSettings,
): TeamTerm[] {
  const result: TeamTerm[] = [];
  for (const group of groups) {
    if (group.kind !== "synonym" || group.preferred === undefined) continue;
    const { preferred } = group;
    const dimensions = chosenDimensions(group);
    const places: TeamTermPlace[] = dimensions.map((dimension) => ({
      dimension,
      termDocs:
        counts.repo.dimensions.get(dimension)?.get(preferred)?.docs ?? 0,
      docs: counts.repo.dimensionDocs.get(dimension) ?? 0,
    }));
    result.push({
      groupId: group.id,
      term: preferred,
      places,
      settled: isSettled(counts, dimensions, preferred, settings),
    });
  }
  return result;
}
