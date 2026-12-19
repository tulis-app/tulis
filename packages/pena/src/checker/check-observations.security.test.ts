import { expectLinearTime } from "@tulis/testkit";
import { describe, expect, it } from "vitest";
import type { Observation } from "../extract/observation.js";
import type { IndexCounts, ValueCount } from "../indexer/aggregate.js";
import { checkObservations } from "./check-observations.js";

const SETTINGS = {
  threshold: 0.8,
  minDocs: 5,
  confidence: {
    weights: { share: 0.4, docs: 0.2, recency: 0.2, history: 0.2 },
    threshold: 0.8,
    minDocs: 5,
    recency: { kind: "equal", reason: "no-history" } as const,
    groups: [],
  },
};

function observe(dimension: string, value: string, line = 1): Observation {
  return {
    dimension,
    value,
    range: { start: 0, end: 1 },
    line,
    text: "t",
  };
}

function repoCounts(
  entries: readonly (readonly [string, number, readonly [string, number][]])[],
): IndexCounts {
  const dimensions = new Map<string, Map<string, ValueCount>>();
  const dimensionDocs = new Map<string, number>();
  for (const [dimension, docs, values] of entries) {
    dimensions.set(
      dimension,
      new Map(
        values.map(([value, n]) => [
          value,
          { observations: n, docs, weight: n },
        ]),
      ),
    );
    dimensionDocs.set(dimension, docs);
  }
  return {
    repo: { docs: 50, dimensions, dimensionDocs },
    docTypes: new Map(),
    untypedDocs: 0,
  };
}

describe("names that exist on Object.prototype", () => {
  const NAMES = ["__proto__", "constructor", "toString"];

  it("are flagged like any other name", () => {
    for (const name of NAMES) {
      const input = repoCounts([[name, 20, [[name, 50]]]]);
      const outcome = checkObservations(
        [observe(name, name), observe(name, "other")],
        input,
        undefined,
        SETTINGS,
      );
      expect(outcome.flags).toHaveLength(1);
      expect(outcome.flags[0]?.winner).toBe(name);
      expect(outcome.flags[0]?.observation.value).toBe("other");
      expect(outcome.tooFewDocs).toEqual([]);
    }
  });

  it("are too-few-docs when prod never counted them", () => {
    // An inherited lookup would find a function and change the result.
    const input = repoCounts([["h.case", 20, [["a", 50]]]]);
    const outcome = checkObservations(
      NAMES.map((name) => observe(name, "x")),
      input,
      "constructor",
      SETTINGS,
    );
    expect(outcome.flags).toEqual([]);
    expect(outcome.tooFewDocs.map((entry) => entry.verdict.dimension)).toEqual([
      "__proto__",
      "constructor",
      "toString",
    ]);
    expect(
      outcome.tooFewDocs.map((entry) => entry.observations.length),
    ).toEqual([1, 1, 1]);
  });

  it("leave Object.prototype untouched", () => {
    const input = repoCounts([["__proto__", 20, [["constructor", 50]]]]);
    checkObservations(
      [observe("__proto__", "toString")],
      input,
      undefined,
      SETTINGS,
    );
    expect(Object.getPrototypeOf({})).toBe(Object.prototype);
    expect(Object.keys(Object.prototype)).toEqual([]);
  });
});

describe("checkObservations is linear", () => {
  /** Many observations in one dimension, then many distinct dimensions. */
  function prepareCheck(size: number): () => unknown {
    const input = repoCounts([["h.case", 20, [["a", 50]]]]);
    const observations: Observation[] = [];
    // Distinct dimensions first, so a linear search of the seen ones is slow.
    for (let index = 0; index < size; index += 1) {
      observations.push(observe("dim." + String(index), "x", index));
    }
    for (let index = 0; index < size; index += 1) {
      observations.push(observe("h.case", index % 2 === 0 ? "a" : "b", index));
    }
    return () => checkObservations(observations, input, undefined, SETTINGS);
  }

  it("10,000 observations after 10,000 distinct dimensions", () => {
    expectLinearTime({
      prepare: prepareCheck,
      probe: { size: 10_000, limitMs: 180 },
      sizes: [1250, 10_000],
      smallLimitMs: 180,
      largeLimitMs: 180,
      slack: 4,
      floorMs: 180,
    });
  });
});
