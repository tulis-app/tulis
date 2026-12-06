import { describe, expect, it } from "vitest";
import type { Observation } from "../extract/observation.js";
import type { AnalysedDoc } from "./doc-analysis.js";
import { isStillTitle, settleHeadingCase } from "./settle-heading-case.js";

function observation(
  dimension: string,
  value: string,
  start: number,
): Observation {
  return {
    dimension,
    value,
    range: { start, end: start + 3 },
    line: 1,
    text: "x",
  };
}

const DOC: AnalysedDoc = {
  kind: "analysed",
  syntax: "markdown",
  frontmatter: undefined,
  observations: [
    observation("term.sign-in", "log-in", 0),
    observation("heading.case.h1", "title", 10),
    observation("heading.case.h2plus", "sentence", 20),
    observation("heading.case.h2plus", "title", 30),
    observation("heading.case.h2plus", "title", 40),
    observation("code.fence", "backtick", 50),
  ],
  titleHeadings: [
    { observation: 1, keys: ["docker", "tulis"] },
    { observation: 3, keys: ["docker"] },
  ],
  wordCase: [],
  wordForms: [],
  problems: [],
  templates: [],
};

describe("isStillTitle", () => {
  it("is false when every key is known", () => {
    expect(isStillTitle(["a", "b"], new Set(["a", "b", "c"]))).toBe(false);
  });
  it("is true when one key is unknown", () => {
    expect(isStillTitle(["a", "b"], new Set(["a"]))).toBe(true);
  });
  it("is true for an empty set", () => {
    expect(isStillTitle(["a"], new Set())).toBe(true);
  });
});

describe("settleHeadingCase", () => {
  it("drops a title heading when all its keys are known", () => {
    const result = settleHeadingCase(DOC, new Set(["docker", "tulis"]));
    expect(result).toEqual([
      DOC.observations[0],
      DOC.observations[2],
      DOC.observations[4],
      DOC.observations[5],
    ]);
  });

  it("keeps a heading when one key is unknown", () => {
    const result = settleHeadingCase(DOC, new Set(["docker"]));
    expect(result).toEqual([
      DOC.observations[0],
      DOC.observations[1],
      DOC.observations[2],
      DOC.observations[4],
      DOC.observations[5],
    ]);
  });

  it("keeps everything for an empty set", () => {
    expect(settleHeadingCase(DOC, new Set())).toEqual(DOC.observations);
  });

  it("never drops a sentence-case or non-listed title heading", () => {
    const result = settleHeadingCase(DOC, new Set(["docker", "tulis"]));
    expect(result).toContain(DOC.observations[2]);
    expect(result).toContain(DOC.observations[4]);
  });

  it("does not change the input", () => {
    settleHeadingCase(DOC, new Set(["docker", "tulis"]));
    expect(DOC.observations).toHaveLength(6);
  });
});
