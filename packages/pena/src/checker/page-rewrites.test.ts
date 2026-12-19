import { describe, expect, it } from "vitest";
import type { Observation } from "../extract/observation.js";
import { addTermSuggestions } from "./page-rewrites.js";
import { limitRewritesToChangedLines } from "./check-scope.js";
import type { CheckFlag, TemplateRewrite } from "./check-model.js";
import type { ChangedLines } from "./scope-model.js";

function flagAt(
  dimension: string,
  value: string,
  range: { start: number; end: number },
  winner: string,
): CheckFlag {
  const observation: Observation = {
    dimension,
    value,
    range,
    line: 1,
    text: "",
  };
  return {
    observation,
    winner,
    confidence: { score: 0.5, level: "hint", inputs: [] },
    verdict: {
      dimension,
      scope: { kind: "repo", reason: "no-doc-type" },
      decision: {
        dimension,
        status: "convention",
        winner,
        totalObservations: 10,
        docs: 10,
        values: [],
        otherValues: 0,
        otherObservations: 0,
      },
    },
  };
}

describe("addTermSuggestions", () => {
  const source = "You logged in. Then Login now.";

  it("gives word-choice flags the winner in the writer's word form", () => {
    const flags = [
      flagAt("term.sign-in", "log in", { start: 4, end: 13 }, "sign in"),
      flagAt("term.log-in.verb", "login", { start: 20, end: 25 }, "log in"),
    ];
    const result = addTermSuggestions(flags, source);
    expect(result.map((flag) => flag.suggestion)).toEqual([
      "signed in",
      "Log in",
    ]);
  });

  it("gives a position-group flag its suggestion", () => {
    const text = "Read the how-to guides.";
    const flags = [
      flagAt(
        "term.howto.before-noun",
        "how-to",
        { start: 9, end: 15 },
        "how to",
      ),
    ];
    const [flag] = addTermSuggestions(flags, text);
    expect(flag?.suggestion).toBe("how to");
  });

  it("leaves other flags without a suggestion", () => {
    const flags = [
      flagAt("heading.case.h1", "title", { start: 0, end: 3 }, "sentence"),
    ];
    const [flag] = addTermSuggestions(flags, source);
    expect(flag).toBe(flags[0]);
    expect(flag).not.toHaveProperty("suggestion");
  });
});

function rewriteAt(start: number, end: number, line: number): TemplateRewrite {
  return {
    range: { start, end },
    line,
    text: "t",
    rewrite: "r",
    match: {
      hash: "h",
      text: "x",
      uses: 1,
      docs: 1,
      addedWords: 0,
      reordered: false,
      wordEdits: 1,
    },
    confidence: { score: 0.5, level: "hint", inputs: [] },
  };
}

describe("limitRewritesToChangedLines", () => {
  const text = "one\ntwo\nthree\nfour\n";
  // Line 2 ("two"), and a sentence over lines 3 to 4.
  const rewrites = [rewriteAt(4, 7, 2), rewriteAt(8, 18, 3)];
  const changed = (...lines: number[]): ChangedLines => ({
    kind: "changed",
    base: "abc",
    lines: new Set(lines),
  });

  it("keeps a rewrite when any line of its sentence changed", () => {
    expect(limitRewritesToChangedLines(rewrites, text, changed(2))).toEqual([
      rewrites[0],
    ]);
    expect(limitRewritesToChangedLines(rewrites, text, changed(4))).toEqual([
      rewrites[1],
    ]);
    expect(limitRewritesToChangedLines(rewrites, text, changed(2, 3))).toEqual(
      rewrites,
    );
  });

  it("keeps none for an empty or unrelated change", () => {
    expect(limitRewritesToChangedLines(rewrites, text, changed())).toEqual([]);
    expect(limitRewritesToChangedLines(rewrites, text, changed(1))).toEqual([]);
  });

  it("limits nothing unless lines changed", () => {
    const whole: ChangedLines = { kind: "whole-file", reason: "no-head" };
    const added: ChangedLines = { kind: "new-file", base: "abc" };
    expect(limitRewritesToChangedLines(rewrites, text, whole)).toBe(rewrites);
    expect(limitRewritesToChangedLines(rewrites, text, added)).toBe(rewrites);
  });

  it("reads offsets after a leading byte order mark is dropped", () => {
    const bom = String.fromCodePoint(0xfeff);
    expect(
      limitRewritesToChangedLines(rewrites, bom + text, changed(2)),
    ).toEqual([rewrites[0]]);
  });
});
