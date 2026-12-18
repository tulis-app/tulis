import { describe, expect, it } from "vitest";
import {
  countDocs,
  type CountedDoc,
  type DocTypeCounts,
  type IndexCounts,
  type ObservationCounts,
  type ScopeCounts,
} from "../indexer/aggregate.js";
import type { DocType } from "../doc-types/resolve-doc-type.js";
import type { ProdCopy } from "./scope-model.js";
import { subtractDoc } from "./subtract-doc.js";

type Spec = readonly (readonly [
  string,
  readonly (readonly [string, number])[],
])[];

function observed(spec: Spec): ObservationCounts {
  return new Map(
    spec.map(([dimension, values]) => [dimension, new Map(values)]),
  );
}

const GUIDE: DocType = { from: "folder", type: "guides" };
const NONE: DocType = { from: "none" };

function doc(docType: DocType, spec: Spec, weight = 1): CountedDoc {
  return { docType, counts: observed(spec), weight };
}

function copyOf(counted: CountedDoc): ProdCopy {
  return {
    docType: counted.docType,
    counts: counted.counts,
    weight: counted.weight,
    templates: [],
  };
}

/** Maps as nested arrays, so key order is compared too. */
function scopeShape(scope: ScopeCounts): unknown {
  return {
    docs: scope.docs,
    dimensions: [...scope.dimensions].map(([dimension, values]) => [
      dimension,
      [...values],
    ]),
    dimensionDocs: [...scope.dimensionDocs],
  };
}

function typeShape(type: DocTypeCounts): unknown {
  return {
    scope: scopeShape(type),
    frontmatter: type.assignedBy.frontmatter,
    folder: type.assignedBy.folder,
    rules: [...type.assignedBy.rules],
  };
}

function shape(counts: IndexCounts): unknown {
  return {
    repo: scopeShape(counts.repo),
    docTypes: [...counts.docTypes].map(([name, type]) => [
      name,
      typeShape(type),
    ]),
    untypedDocs: counts.untypedDocs,
  };
}

/** The counts with every value's weight set to 0, to compare the rest exactly. */
function withoutWeights(counts: IndexCounts): IndexCounts {
  const clear = (scope: ScopeCounts): ScopeCounts => ({
    ...scope,
    dimensions: new Map(
      [...scope.dimensions].map(([dimension, values]) => [
        dimension,
        new Map(
          [...values].map(([value, count]) => [value, { ...count, weight: 0 }]),
        ),
      ]),
    ),
  });
  return {
    ...counts,
    repo: clear(counts.repo),
    docTypes: new Map(
      [...counts.docTypes].map(([name, type]) => [
        name,
        { ...type, ...clear(type) },
      ]),
    ),
  };
}

/** A deep copy that keeps Maps, to prove the input is not changed. */
function snapshot(counts: IndexCounts): unknown {
  return structuredClone(shape(counts));
}

const A = doc(GUIDE, [
  ["case", [["sentence", 2]]],
  ["list", [["dash", 1]]],
]);
const B = doc(GUIDE, [
  [
    "case",
    [
      ["sentence", 1],
      ["title", 3],
    ],
  ],
  ["order", [["asc", 4]]],
]);
const C = doc({ from: "folder", type: "ref" }, [["case", [["title", 1]]]]);

// Every refusal uses this one message, so a different error means a bug.
const NOT_IN_COUNTS = "The prod copy is not part of the index counts.";

describe("subtractDoc", () => {
  it("lowers repo and doc type: docs, dimensionDocs, observations and docs", () => {
    const counts = countDocs([A, B, C]);
    const result = subtractDoc(counts, copyOf(B));
    expect(result.repo.docs).toBe(2);
    expect(result.repo.dimensionDocs.get("case")).toBe(2);
    expect(result.repo.dimensions.get("case")?.get("sentence")).toEqual({
      observations: 2,
      docs: 1,
      weight: 2,
    });
    expect(result.repo.dimensions.get("case")?.get("title")).toEqual({
      observations: 1,
      docs: 1,
      weight: 1,
    });
    const guides = result.docTypes.get("guides");
    expect(guides?.docs).toBe(1);
    expect(guides?.dimensionDocs.get("case")).toBe(1);
    expect(guides?.dimensions.get("case")?.get("sentence")).toEqual({
      observations: 2,
      docs: 1,
      weight: 2,
    });
    expect(guides?.dimensions.get("case")?.has("title")).toBe(false);
    expect(result.docTypes.get("ref")).toBe(counts.docTypes.get("ref"));
  });

  it("equals the counts of the same docs without the copy", () => {
    const docs = [A, B, C, doc(NONE, [["case", [["sentence", 1]]]])];
    for (const copy of docs) {
      const rest = docs.filter((other) => other !== copy);
      expect(shape(subtractDoc(countDocs(docs), copyOf(copy)))).toEqual(
        shape(countDocs(rest)),
      );
    }
  });

  it("lowers weights by observations times the copy's weight", () => {
    const old = doc(GUIDE, [["case", [["sentence", 2]]]], 0.5);
    const fresh = doc(GUIDE, [["case", [["sentence", 3]]]], 1);
    const other = doc(GUIDE, [["case", [["title", 1]]]], 0.25);
    const docs = [old, fresh, other];
    for (const copy of docs) {
      const rest = docs.filter((candidate) => candidate !== copy);
      const result = subtractDoc(countDocs(docs), copyOf(copy));
      const expected = countDocs(rest);
      expect(shape(withoutWeights(result))).toEqual(
        shape(withoutWeights(expected)),
      );
      for (const [value, count] of expected.repo.dimensions.get("case") ?? []) {
        expect(
          result.repo.dimensions.get("case")?.get(value)?.weight,
        ).toBeCloseTo(count.weight);
        expect(
          result.docTypes.get("guides")?.dimensions.get("case")?.get(value)
            ?.weight,
        ).toBeCloseTo(count.weight);
      }
    }
  });

  it("never lowers a weight below 0", () => {
    const only = doc(GUIDE, [["case", [["sentence", 1]]]], 0.1);
    const other = doc(GUIDE, [["case", [["sentence", 1]]]], 0.2);
    const counts = countDocs([only, other]);
    // A copy that weighs more than the sum leaves a negative remainder.
    const heavy: ProdCopy = { ...copyOf(only), weight: 0.5 };
    const result = subtractDoc(counts, heavy);
    expect(result.repo.dimensions.get("case")?.get("sentence")?.weight).toBe(0);
  });

  it("removes a value only the copy used", () => {
    const result = subtractDoc(countDocs([A, B]), copyOf(B));
    expect(result.repo.dimensions.get("case")?.has("title")).toBe(false);
    expect(
      result.docTypes.get("guides")?.dimensions.get("case")?.has("title"),
    ).toBe(false);
  });

  it("removes a dimension only the copy used, with its dimensionDocs entry", () => {
    const result = subtractDoc(countDocs([A, B]), copyOf(B));
    expect(result.repo.dimensions.has("order")).toBe(false);
    expect(result.repo.dimensionDocs.has("order")).toBe(false);
    const guides = result.docTypes.get("guides");
    expect(guides?.dimensions.has("order")).toBe(false);
    expect(guides?.dimensionDocs.has("order")).toBe(false);
  });

  it("removes a doc type whose only doc is the copy", () => {
    const result = subtractDoc(countDocs([A, B, C]), copyOf(C));
    expect([...result.docTypes.keys()]).toEqual(["guides"]);
    expect(result.repo.docs).toBe(2);
  });

  it("lowers untypedDocs only for an untyped copy", () => {
    const untyped = doc(NONE, [["case", [["sentence", 1]]]]);
    const counts = countDocs([A, untyped]);
    const result = subtractDoc(counts, copyOf(untyped));
    expect(result.untypedDocs).toBe(0);
    expect(result.docTypes).toBe(counts.docTypes);
    expect(result.repo.docs).toBe(1);
  });

  it("lowers assignedBy for frontmatter, folder and a rule", () => {
    const front = doc({ from: "frontmatter", type: "guides" }, [
      ["case", [["sentence", 1]]],
    ]);
    const rule1 = doc({ from: "rule", type: "guides", rule: 1 }, [
      ["case", [["sentence", 1]]],
    ]);
    const rule0 = doc({ from: "rule", type: "guides", rule: 0 }, [
      ["case", [["sentence", 1]]],
    ]);
    const folder = doc(GUIDE, [["case", [["sentence", 1]]]]);
    const docs = [front, folder, rule0, rule1, rule1];
    const before = countDocs(docs);
    expect(before.docTypes.get("guides")?.assignedBy.rules.get(1)).toBe(2);
    for (const copy of [front, folder, rule0, rule1]) {
      const rest = [...docs];
      rest.splice(rest.indexOf(copy), 1);
      expect(shape(subtractDoc(before, copyOf(copy)))).toEqual(
        shape(countDocs(rest)),
      );
    }
    const noRule0 = subtractDoc(before, copyOf(rule0));
    expect([
      ...(noRule0.docTypes.get("guides")?.assignedBy.rules ?? []),
    ]).toEqual([[1, 2]]);
  });

  it("keeps every map sorted", () => {
    const wide = doc(GUIDE, [
      [
        "b",
        [
          ["y", 1],
          ["x", 1],
        ],
      ],
      ["a", [["z", 1]]],
    ]);
    const other = doc(GUIDE, [
      ["c", [["q", 1]]],
      [
        "b",
        [
          ["x", 1],
          ["w", 1],
        ],
      ],
    ]);
    const result = subtractDoc(countDocs([wide, other, C]), copyOf(other));
    expect([...result.repo.dimensions.keys()]).toEqual(["a", "b", "case"]);
    expect([...(result.repo.dimensions.get("b")?.keys() ?? [])]).toEqual([
      "x",
      "y",
    ]);
    expect([...result.repo.dimensionDocs.keys()]).toEqual(["a", "b", "case"]);
  });

  it("does not change the input", () => {
    const counts = countDocs([A, B, C]);
    const before = snapshot(counts);
    subtractDoc(counts, copyOf(B));
    subtractDoc(counts, copyOf(C));
    expect(shape(counts)).toEqual(before);
  });

  it("throws when the copy is not in the counts", () => {
    const counts = countDocs([A, C]);
    const before = snapshot(counts);
    const missingType = doc({ from: "folder", type: "other" }, [
      ["case", [["sentence", 1]]],
    ]);
    const missingValue = doc(GUIDE, [["case", [["nothere", 1]]]]);
    const missingDimension = doc(GUIDE, [["nothere", [["sentence", 1]]]]);
    const tooMany = doc(GUIDE, [["case", [["sentence", 3]]]]);
    const noUntyped = doc(NONE, [["case", [["sentence", 1]]]]);
    const noFolderDocs = doc({ from: "frontmatter", type: "guides" }, [
      ["case", [["sentence", 1]]],
    ]);
    const noRule = doc({ from: "rule", type: "guides", rule: 0 }, [
      ["case", [["sentence", 1]]],
    ]);
    for (const bad of [
      missingType,
      missingValue,
      missingDimension,
      tooMany,
      noUntyped,
      noFolderDocs,
      noRule,
    ]) {
      expect(() => subtractDoc(counts, copyOf(bad))).toThrow(NOT_IN_COUNTS);
    }
    // Subtracting a doc that is there, twice, goes below zero.
    const once = subtractDoc(counts, copyOf(A));
    expect(() => subtractDoc(once, copyOf(A))).toThrow(NOT_IN_COUNTS);
    expect(shape(counts)).toEqual(before);
  });

  it("throws when only the observation count would go negative", () => {
    // Two docs use "sentence", so the doc count stays above zero.
    const counts = countDocs([A, B]);
    const tooMany = doc(GUIDE, [["case", [["sentence", 9]]]]);
    expect(() => subtractDoc(counts, copyOf(tooMany))).toThrow(NOT_IN_COUNTS);
  });

  it("throws for a copy with a count that is not positive", () => {
    const counts = countDocs([A, B]);
    const zero = doc(GUIDE, [["case", [["sentence", 0]]]]);
    const negative = doc(GUIDE, [["case", [["sentence", -1]]]]);
    expect(() => subtractDoc(counts, copyOf(zero))).toThrow(NOT_IN_COUNTS);
    expect(() => subtractDoc(counts, copyOf(negative))).toThrow(NOT_IN_COUNTS);
  });

  it("throws for names that exist only on Object.prototype", () => {
    // A plain-object lookup would find these and not notice they are missing.
    const counts = countDocs([A, C]);
    for (const name of ["__proto__", "constructor", "toString"]) {
      const missingValue = doc(GUIDE, [["case", [[name, 1]]]]);
      const missingDimension = doc(GUIDE, [[name, [["sentence", 1]]]]);
      const missingType = doc({ from: "folder", type: name }, [
        ["case", [["sentence", 1]]],
      ]);
      for (const bad of [missingValue, missingDimension, missingType]) {
        expect(() => subtractDoc(counts, copyOf(bad))).toThrow(NOT_IN_COUNTS);
      }
    }
  });

  it("works with dimension, value and doc type names that are object keys", () => {
    const names = ["__proto__", "constructor", "toString"];
    const odd = (type: string): CountedDoc =>
      doc({ from: "folder", type }, [
        ...names.map((name): Spec[number] => [
          name,
          [...names.map((v): [string, number] => [v, 2])],
        ]),
      ]);
    const docs = [odd("__proto__"), odd("constructor"), odd("toString")];
    const counts = countDocs(docs);
    const keysBefore = Object.getOwnPropertyNames(Object.prototype).sort();
    for (const copy of docs) {
      const rest = docs.filter((other) => other !== copy);
      expect(shape(subtractDoc(counts, copyOf(copy)))).toEqual(
        shape(countDocs(rest)),
      );
    }
    const result = subtractDoc(counts, copyOf(docs[0] ?? A));
    expect(result.docTypes.has("__proto__")).toBe(false);
    expect(result.repo.dimensions.get("__proto__")?.get("__proto__")).toEqual({
      observations: 4,
      docs: 2,
      weight: 4,
    });
    expect(Object.getOwnPropertyNames(Object.prototype).sort()).toEqual(
      keysBefore,
    );
    expect(Object.keys(Object.prototype)).toEqual([]);
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
  });
});
