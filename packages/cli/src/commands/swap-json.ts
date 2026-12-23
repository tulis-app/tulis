/** The JSON form of the swaps found in the history, shared by commands. */
import type { SwapEvidence } from "@tulis/pena";

/** ISO 8601 in UTC, or null for a time no date can hold. */
function isoDate(unixSeconds: number): string | null {
  const date = new Date(unixSeconds * 1000);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

/** Built field by field, so a field added to the model later can't leak. */
export function swapEvidenceFields(evidence: SwapEvidence) {
  return {
    commits: evidence.commits,
    directions: evidence.directions.map((direction) => ({
      from: direction.from,
      to: direction.to,
      swaps: direction.swaps,
      commits: direction.commits,
      newestDate: isoDate(direction.newestTime),
    })),
    examples: evidence.examples.map((place) => ({
      commit: place.commit,
      file: place.path,
      line: place.line,
    })),
  };
}
