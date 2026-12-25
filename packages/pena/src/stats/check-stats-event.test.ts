import { describe, expect, it } from "vitest";
import {
  TEMPLATE_REWRITE_CHECK,
  type CheckFlag,
  type TemplateRewrite,
} from "../checker/check-model.js";
import type {
  Confidence,
  ConfidenceLevel,
} from "../checker/confidence-model.js";
import { checkStatsEvent, shownLevel } from "./check-stats-event.js";

const SECRET = "Zorp the customer";

function confidence(level: ConfidenceLevel): Confidence {
  return { score: 0.5, level, inputs: [] };
}

function flag(dimension: string, level: ConfidenceLevel): CheckFlag {
  return {
    observation: {
      dimension,
      value: SECRET,
      range: { start: 0, end: 1 },
      line: 1,
      text: SECRET,
    },
    winner: SECRET,
    verdict: {
      dimension,
      scope: { kind: "repo", reason: "no-doc-type" },
      decision: {
        dimension,
        status: "convention",
        winner: SECRET,
        totalObservations: 0,
        docs: 0,
        values: [],
        otherValues: 0,
        otherObservations: 0,
      },
    },
    confidence: confidence(level),
    suggestion: SECRET,
  };
}

function rewrite(level: ConfidenceLevel): TemplateRewrite {
  return {
    range: { start: 0, end: 1 },
    line: 1,
    text: SECRET,
    rewrite: SECRET,
    match: {
      hash: "hash",
      text: SECRET,
      uses: 2,
      docs: 2,
      addedWords: 0,
      reordered: false,
      wordEdits: 1,
    },
    confidence: confidence(level),
  };
}

function page(
  flags: readonly CheckFlag[],
  rewrites: readonly TemplateRewrite[],
) {
  return {
    outcome: { flags, noClearConvention: [], tooFewDocs: [] },
    rewrites,
  };
}

describe("shownLevel", () => {
  it("is strong only for a strong flag", () => {
    expect(shownLevel(confidence("strong"))).toBe("strong");
    expect(shownLevel(confidence("hint"))).toBe("hint");
  });
});

describe("checkStatsEvent", () => {
  const event = checkStatsEvent([
    page(
      [flag("term.sign-in", "strong"), flag("heading.case.h1", "hint")],
      [rewrite("strong"), rewrite("hint")],
    ),
    page([], []),
  ]);

  it("lists each page's flags and rewrites by check name and level", () => {
    expect(event).toEqual({
      kind: "check",
      pages: [
        [
          { check: "term.sign-in", level: "strong" },
          { check: "heading.case.h1", level: "hint" },
          { check: TEMPLATE_REWRITE_CHECK, level: "strong" },
          { check: TEMPLATE_REWRITE_CHECK, level: "hint" },
        ],
        [],
      ],
    });
  });

  it("holds no text from the page", () => {
    expect(JSON.stringify(event)).not.toContain(SECRET);
  });
});
