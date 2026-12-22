// Test-only helper. Never import it from product code.

import type {
  CheckFlag,
  CheckOutcome,
  TemplateRewrite,
} from "../checker/check-model.js";

/** A word flag over `source.slice(start, end)`, with or without a suggestion. */
export function wordFlag(
  start: number,
  end: number,
  suggestion?: string,
  dimension = "term.sign-in",
): CheckFlag {
  return {
    observation: {
      dimension,
      value: "x",
      range: { start, end },
      line: 1,
      text: "x",
    },
    winner: "y",
    verdict: {
      dimension,
      scope: { kind: "repo", reason: "no-doc-type" },
      decision: {
        dimension,
        status: "convention",
        winner: "y",
        totalObservations: 5,
        docs: 5,
        values: [],
        otherValues: 0,
        otherObservations: 0,
      },
    },
    confidence: { score: 0.9, level: "strong", inputs: [] },
    ...(suggestion === undefined ? {} : { suggestion }),
  };
}

/**
 * A flag with no suggestion for any check: the page has `value`, the house
 * style is `winner`, and the observation covers `start` to `end`.
 */
export function flagOf(
  dimension: string,
  value: string,
  winner: string,
  start: number,
  end: number,
): CheckFlag {
  const base = wordFlag(start, end, undefined, dimension);
  return {
    ...base,
    observation: { ...base.observation, value },
    winner,
  };
}

/** A sentence rewrite for the sentence at the range. */
export function rewriteOf(
  start: number,
  end: number,
  text: string,
  rewrite: string,
): TemplateRewrite {
  return {
    range: { start, end },
    line: 1,
    text,
    rewrite,
    match: {
      hash: "h",
      text: rewrite,
      uses: 5,
      docs: 5,
      addedWords: 0,
      reordered: false,
      wordEdits: 1,
    },
    confidence: { score: 0.9, level: "strong", inputs: [] },
  };
}

export function outcomeOf(flags: readonly CheckFlag[]): CheckOutcome {
  return { flags, noClearConvention: [], tooFewDocs: [] };
}
