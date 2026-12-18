import { describe, expect, it } from "vitest";
import type { DocType } from "../doc-types/resolve-doc-type.js";
import type { Observation } from "../extract/observation.js";
import {
  countDocs,
  settleCounts,
  summariseAnalysis,
  type ObservationCounts,
} from "./aggregate.js";
import type { AnalysedDoc } from "./doc-analysis.js";

function counts(
  entries: Record<string, Record<string, number>>,
): ObservationCounts {
  return new Map(
    Object.entries(entries).map(([dimension, values]) => [
      dimension,
      new Map(Object.entries(values)),
    ]),
  );
}

const GUIDE: DocType = { from: "frontmatter", type: "guide" };
const NONE: DocType = { from: "none" };

describe("countDocs", () => {
  it("counts observations per value and docs once per value", () => {
    const result = countDocs([
      { docType: GUIDE, counts: counts({ "a.b": { x: 3, y: 1 } }), weight: 1 },
      { docType: GUIDE, counts: counts({ "a.b": { x: 2 } }), weight: 1 },
    ]);
    expect(result.repo.docs).toBe(2);
    expect(result.repo.dimensions.get("a.b")?.get("x")).toEqual({
      observations: 5,
      docs: 2,
      weight: 5,
    });
    expect(result.repo.dimensions.get("a.b")?.get("y")).toEqual({
      observations: 1,
      docs: 1,
      weight: 1,
    });
    expect(result.docTypes.get("guide")?.docs).toBe(2);
  });

  it("sums observations times each doc's weight, in the repo and in doc types", () => {
    const result = countDocs([
      { docType: GUIDE, counts: counts({ "a.b": { x: 3 } }), weight: 1 },
      { docType: GUIDE, counts: counts({ "a.b": { x: 2 } }), weight: 0.5 },
      {
        docType: { from: "frontmatter", type: "ref" },
        counts: counts({ "a.b": { x: 4 } }),
        weight: 0.25,
      },
    ]);
    const repo = result.repo.dimensions.get("a.b")?.get("x");
    expect(repo?.weight).toBeCloseTo(3 + 1 + 1);
    expect(repo?.observations).toBe(9);
    expect(repo?.docs).toBe(3);
    const guide = result.docTypes.get("guide")?.dimensions.get("a.b")?.get("x");
    expect(guide?.weight).toBeCloseTo(4);
    expect(guide?.observations).toBe(5);
    const ref = result.docTypes.get("ref")?.dimensions.get("a.b")?.get("x");
    expect(ref?.weight).toBeCloseTo(1);
  });

  it("counts a doc of type none in the repo only", () => {
    const result = countDocs([
      { docType: NONE, counts: counts({ "a.b": { x: 1 } }), weight: 1 },
      { docType: GUIDE, counts: counts({ "a.b": { x: 1 } }), weight: 1 },
    ]);
    expect(result.untypedDocs).toBe(1);
    expect(result.repo.docs).toBe(2);
    expect(result.repo.dimensions.get("a.b")?.get("x")?.docs).toBe(2);
    expect(
      result.docTypes.get("guide")?.dimensions.get("a.b")?.get("x")?.docs,
    ).toBe(1);
    expect([...result.docTypes.keys()]).toEqual(["guide"]);
  });

  it("counts how docs were assigned a type, rules by index", () => {
    const rule = (index: number): DocType => ({
      from: "rule",
      type: "ref",
      rule: index,
    });
    const result = countDocs(
      [
        GUIDE,
        { from: "folder", type: "ref" } as DocType,
        rule(10),
        rule(2),
        rule(10),
        { from: "folder", type: "ref" } as DocType,
      ].map((docType) => ({ docType, counts: counts({}), weight: 1 })),
    );
    expect(result.docTypes.get("guide")?.assignedBy).toEqual({
      frontmatter: 1,
      folder: 0,
      rules: new Map(),
    });
    const ref = result.docTypes.get("ref");
    expect(ref?.docs).toBe(5);
    expect(ref?.assignedBy.frontmatter).toBe(0);
    expect(ref?.assignedBy.folder).toBe(2);
    // Numeric order: 2 before 10.
    expect([...(ref?.assignedBy.rules ?? [])]).toEqual([
      [2, 1],
      [10, 2],
    ]);
  });

  it("sorts doc types, dimensions and values by string order", () => {
    const result = countDocs([
      {
        docType: { from: "folder", type: "zeta" },
        counts: counts({ "b.x": { y: 1, a: 1 }, "a.x": { b: 1 } }),
        weight: 1,
      },
      {
        docType: { from: "folder", type: "alpha" },
        counts: counts({ "b.x": { m: 1 } }),
        weight: 1,
      },
    ]);
    expect([...result.docTypes.keys()]).toEqual(["alpha", "zeta"]);
    expect([...result.repo.dimensions.keys()]).toEqual(["a.x", "b.x"]);
    expect([...(result.repo.dimensions.get("b.x")?.keys() ?? [])]).toEqual([
      "a",
      "m",
      "y",
    ]);
  });

  it("gives empty counts for no docs", () => {
    const result = countDocs([]);
    expect(result.repo).toEqual({
      docs: 0,
      dimensions: new Map(),
      dimensionDocs: new Map(),
    });
    expect(result.docTypes.size).toBe(0);
    expect(result.untypedDocs).toBe(0);
  });
});

function observation(dimension: string, value: string): Observation {
  return { dimension, value, range: { start: 0, end: 1 }, line: 1, text: "x" };
}

const ANALYSIS: AnalysedDoc = {
  kind: "analysed",
  syntax: "markdown",
  frontmatter: undefined,
  observations: [
    observation("heading.case.h1", "title"),
    observation("heading.case.h2plus", "title"),
    observation("heading.case.h2plus", "title"),
    observation("term.x", "a"),
    observation("term.x", "a"),
  ],
  titleHeadings: [
    { observation: 0, keys: ["kubernetes"] },
    { observation: 1, keys: ["agent", "pool"] },
  ],
  wordCase: [["kubernetes", 3, 1]],
  wordForms: [["kubernetes", "Kubernetes", 3, 0, 0]],
  problems: [],
  templates: [],
};

describe("dimensionDocs", () => {
  const OTHER: DocType = { from: "frontmatter", type: "other" };

  it("counts a doc once however many values it uses", () => {
    const result = countDocs([
      {
        docType: GUIDE,
        counts: counts({ "a.b": { x: 3, y: 1, z: 2 } }),
        weight: 1,
      },
      {
        docType: GUIDE,
        counts: counts({ "a.b": { x: 1 }, "c.d": { q: 4 } }),
        weight: 1,
      },
    ]);
    expect(result.repo.dimensionDocs).toEqual(
      new Map([
        ["a.b", 2],
        ["c.d", 1],
      ]),
    );
    // The per-value docs add up to 4 for a.b, the distinct count is 2.
    const values = [...(result.repo.dimensions.get("a.b")?.values() ?? [])];
    const sum = values.reduce((a, v) => a + v.docs, 0);
    expect(sum).toBe(4);
  });

  it("counts per doc type, and docs of type none only in the repo", () => {
    const result = countDocs([
      { docType: GUIDE, counts: counts({ "a.b": { x: 1, y: 1 } }), weight: 1 },
      {
        docType: OTHER,
        counts: counts({ "a.b": { x: 1 }, "e.f": { w: 1 } }),
        weight: 1,
      },
      { docType: OTHER, counts: counts({ "a.b": { y: 1 } }), weight: 1 },
      { docType: NONE, counts: counts({ "e.f": { w: 1 } }), weight: 1 },
    ]);
    expect(result.repo.dimensionDocs).toEqual(
      new Map([
        ["a.b", 3],
        ["e.f", 2],
      ]),
    );
    expect(result.docTypes.get("guide")?.dimensionDocs).toEqual(
      new Map([["a.b", 1]]),
    );
    expect(result.docTypes.get("other")?.dimensionDocs).toEqual(
      new Map([
        ["a.b", 2],
        ["e.f", 1],
      ]),
    );
  });

  it("is sorted like dimensions", () => {
    const result = countDocs([
      {
        docType: GUIDE,
        counts: counts({ "z.x": { a: 1 }, "a.x": { a: 1 } }),
        weight: 1,
      },
    ]);
    expect([...result.repo.dimensionDocs.keys()]).toEqual(["a.x", "z.x"]);
    expect([
      ...(result.docTypes.get("guide")?.dimensionDocs.keys() ?? []),
    ]).toEqual(["a.x", "z.x"]);
  });

  it("agrees with dimensions after heading case is settled", () => {
    const summary = summariseAnalysis(ANALYSIS);
    // With these proper nouns the pending h1 title is dropped; h2plus stays.
    const dropped = settleCounts(summary, new Set(["kubernetes"]));
    const kept = settleCounts(summary, new Set());
    const result = countDocs([
      { docType: GUIDE, counts: dropped, weight: 1 },
      { docType: GUIDE, counts: kept, weight: 1 },
    ]);
    const repo = result.repo;
    expect(repo.dimensionDocs.get("heading.case.h1")).toBe(1);
    expect(repo.dimensionDocs.get("heading.case.h2plus")).toBe(2);
    expect(repo.dimensionDocs.get("term.x")).toBe(2);
    expect([...repo.dimensionDocs.keys()]).toEqual([...repo.dimensions.keys()]);
    for (const [dimension, values] of repo.dimensions) {
      const docs = repo.dimensionDocs.get(dimension) ?? 0;
      const sum = [...values.values()].reduce((a, v) => a + v.docs, 0);
      const most = Math.max(...[...values.values()].map((v) => v.docs));
      expect(docs).toBeGreaterThanOrEqual(most);
      expect(docs).toBeLessThanOrEqual(sum);
    }
  });

  it("drops a dimension whose only observation is a dropped title heading", () => {
    const only: AnalysedDoc = {
      ...ANALYSIS,
      observations: [observation("heading.case.h1", "title")],
      titleHeadings: [{ observation: 0, keys: ["kubernetes"] }],
    };
    const settled = settleCounts(
      summariseAnalysis(only),
      new Set(["kubernetes"]),
    );
    const result = countDocs([{ docType: GUIDE, counts: settled, weight: 1 }]);
    expect(result.repo.dimensions.size).toBe(0);
    expect(result.repo.dimensionDocs.size).toBe(0);
  });
});

describe("summariseAnalysis and settleCounts", () => {
  it("sets pending title headings aside and counts the rest", () => {
    const summary = summariseAnalysis(ANALYSIS);
    expect(summary.counts).toEqual(
      counts({ "heading.case.h2plus": { title: 1 }, "term.x": { a: 2 } }),
    );
    expect(summary.pending).toEqual([
      { dimension: "heading.case.h1", keys: ["kubernetes"] },
      { dimension: "heading.case.h2plus", keys: ["agent", "pool"] },
    ]);
    expect(summary.wordCase.get("kubernetes")).toEqual({ upper: 3, lower: 1 });
  });

  it("keeps a heading as title unless every key is a proper noun", () => {
    const summary = summariseAnalysis(ANALYSIS);
    expect(settleCounts(summary, new Set())).toEqual(
      counts({
        "heading.case.h1": { title: 1 },
        "heading.case.h2plus": { title: 2 },
        "term.x": { a: 2 },
      }),
    );
    expect(settleCounts(summary, new Set(["kubernetes", "agent"]))).toEqual(
      counts({ "heading.case.h2plus": { title: 2 }, "term.x": { a: 2 } }),
    );
    expect(
      settleCounts(summary, new Set(["kubernetes", "agent", "pool"])),
    ).toEqual(
      counts({ "heading.case.h2plus": { title: 1 }, "term.x": { a: 2 } }),
    );
  });

  it("does not change the summary when settling", () => {
    const summary = summariseAnalysis(ANALYSIS);
    settleCounts(summary, new Set(["kubernetes"]));
    expect(summary.counts.get("heading.case.h1")).toBeUndefined();
    expect(summary.pending.length).toBe(2);
  });
});
