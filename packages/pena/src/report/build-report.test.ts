import type { VariantGroup } from "../config/variants-types.js";
import { describe, expect, it } from "vitest";
import { DEFAULT_CONFIG } from "../config/config-defaults.js";
import type { TulisConfig } from "../config/config-types.js";
import type {
  DocTypeCounts,
  IndexCounts,
  ScopeCounts,
  ValueCount,
} from "../indexer/aggregate.js";
import type { BuiltIndex } from "../indexer/build-index.js";
import {
  attachEvidence,
  buildHouseStyleReport,
  decideDimension,
  listEvidenceRequests,
} from "./build-report.js";
import {
  MAX_SECTIONS_SHOWN,
  MAX_VALUES_SHOWN,
  SECTIONS_DIMENSION,
} from "./report-model.js";
import type {
  CollectedEvidence,
  EvidenceRequest,
  HouseStyleReport,
  ReportDimension,
} from "./report-model.js";

const COMMITTED_AT = "2026-11-26T14:03:11+01:00";
const SETTINGS = { threshold: 0.8, minDocs: 5 };

/** Value counts where observations equal docs. */
function counts(entries: Record<string, number>): Map<string, ValueCount> {
  return new Map(
    Object.entries(entries).map(([value, n]) => [
      value,
      { observations: n, docs: n, weight: n },
    ]),
  );
}

/** Distinct docs per dimension; by default the sum of the values' docs. */
function scope(
  docs: number,
  dimensions: Record<string, Map<string, ValueCount>>,
  dimensionDocs: Record<string, number> = {},
): ScopeCounts {
  const distinct = new Map<string, number>();
  for (const [name, values] of Object.entries(dimensions)) {
    let sum = 0;
    for (const count of values.values()) sum += count.docs;
    distinct.set(name, dimensionDocs[name] ?? sum);
  }
  return {
    docs,
    dimensions: new Map(Object.entries(dimensions)),
    dimensionDocs: distinct,
  };
}

/** decideDimension with the distinct doc count defaulting to the sum of value docs. */
function decide(
  dimension: string,
  values: ReadonlyMap<string, ValueCount>,
  settings: { threshold: number; minDocs: number },
  dimensionDocs?: number,
): ReportDimension {
  let sum = 0;
  for (const count of values.values()) sum += count.docs;
  return decideDimension(dimension, values, settings, dimensionDocs ?? sum);
}

function docType(
  docs: number,
  dimensions: Record<string, Map<string, ValueCount>>,
  assignedBy?: Partial<DocTypeCounts["assignedBy"]>,
): DocTypeCounts {
  return {
    ...scope(docs, dimensions),
    assignedBy: {
      frontmatter: 0,
      folder: 0,
      rules: new Map(),
      ...assignedBy,
    },
  };
}

function makeIndex(
  repo: ScopeCounts,
  docTypes: Record<string, DocTypeCounts> = {},
  untypedDocs = 0,
  properNounForms: ReadonlyMap<string, string> = new Map(),
): BuiltIndex {
  const indexCounts: IndexCounts = {
    repo,
    docTypes: new Map(Object.entries(docTypes)),
    untypedDocs,
  };
  // Only prod, counts and stats are read by the report model; the rest is empty.
  return {
    prod: {
      branch: "main",
      ref: "refs/remotes/origin/main",
      commit: "abc123",
      source: "remote",
    },
    cacheRebuilt: false,
    docs: [],
    recency: { kind: "weighted", halfLifeDays: 730, complete: true },
    properNouns: new Set(properNounForms.keys()),
    properNounForms,
    counts: indexCounts,
    templates: { repo: new Map(), docTypes: new Map() },
    stats: {
      docs: 40,
      blobs: 40,
      fromCache: 0,
      analysed: 0,
      skipped: 1,
      nonEnglish: 2,
      tooLarge: 3,
      missing: 4,
      sameContent: 0,
    },
    warnings: [],
    moreWarnings: 0,
    freshness: "full",
    pruned: undefined,
  };
}

function config(overrides: Partial<TulisConfig> = {}): TulisConfig {
  return { ...DEFAULT_CONFIG, ...overrides };
}

describe("decideDimension", () => {
  it("is a convention at exactly the threshold", () => {
    const values = new Map<string, ValueCount>([
      ["a", { observations: 4, docs: 5, weight: 4 }],
      ["b", { observations: 1, docs: 1, weight: 1 }],
    ]);
    const result = decide("d", values, SETTINGS);
    expect(result.status).toBe("convention");
    expect(result.winner).toBe("a");
  });

  it("is not a convention just below the threshold", () => {
    const result = decide("d", counts({ a: 79, b: 21 }), SETTINGS);
    expect(result.status).toBe("no-clear-convention");
    expect(result.winner).toBeUndefined();
  });

  it("absorbs float error at the boundary", () => {
    const result = decide("d", counts({ a: 7, b: 3 }), {
      threshold: 0.7,
      minDocs: 5,
    });
    expect(result.status).toBe("convention");
  });

  it("absorbs a tiny float error in the threshold, and no more", () => {
    const values = new Map<string, ValueCount>([
      ["a", { observations: 4, docs: 5, weight: 4 }],
      ["b", { observations: 1, docs: 1, weight: 1 }],
    ]);
    const within = { threshold: 0.8 + 5e-10, minDocs: 5 };
    const beyond = { threshold: 0.8 + 2e-9, minDocs: 5 };
    expect(decide("d", values, within).status).toBe("convention");
    expect(decide("d", values, beyond).status).toBe("no-clear-convention");
  });

  it("calls equal observations a tie even when the docs differ", () => {
    const values = new Map<string, ValueCount>([
      ["a", { observations: 5, docs: 6, weight: 5 }],
      ["b", { observations: 5, docs: 2, weight: 5 }],
    ]);
    const result = decide("d", values, {
      threshold: 0.5,
      minDocs: 5,
    });
    expect(result.status).toBe("no-clear-convention");
    expect(result.values.map((v) => v.value)).toEqual(["a", "b"]);
  });

  it("orders equal counts by name whatever the input order", () => {
    const orders = [
      ["a", "b", "c", "d"],
      ["d", "c", "b", "a"],
      ["c", "a", "d", "b"],
      ["b", "d", "a", "c"],
    ];
    for (const order of orders) {
      const values = new Map<string, ValueCount>(
        order.map((name) => [name, { observations: 2, docs: 2, weight: 2 }]),
      );
      const result = decide("d", values, SETTINGS);
      expect(result.values.map((v) => v.value)).toEqual(["a", "b", "c", "d"]);
    }
  });

  it("gives a share of 0, not NaN, when no value has observations", () => {
    const values = new Map<string, ValueCount>([
      ["a", { observations: 0, docs: 6, weight: 0 }],
    ]);
    const result = decide("d", values, SETTINGS);
    expect(result.totalObservations).toBe(0);
    expect(result.values[0]?.share).toBe(0);
    expect(result.status).toBe("no-clear-convention");
  });

  it("calls a tie at the top no clear convention", () => {
    const result = decide("d", counts({ a: 5, b: 5 }), {
      threshold: 0.5,
      minDocs: 5,
    });
    expect(result.status).toBe("no-clear-convention");
    expect(result.winner).toBeUndefined();
  });

  it("calls a winner seen in too few docs too-few-docs", () => {
    const values = new Map<string, ValueCount>([
      ["a", { observations: 20, docs: 2, weight: 20 }],
      ["b", { observations: 1, docs: 4, weight: 1 }],
    ]);
    const result = decide("d", values, SETTINGS);
    expect(result.status).toBe("too-few-docs");
    expect(result.winner).toBeUndefined();
  });

  it("calls a split with a low top share no clear convention even with few top docs", () => {
    const values = new Map<string, ValueCount>([
      ["a", { observations: 6, docs: 3, weight: 6 }],
      ["b", { observations: 5, docs: 3, weight: 5 }],
    ]);
    expect(decide("d", values, SETTINGS).status).toBe("no-clear-convention");
  });

  it("is too-few-docs when docs across values are below minDocs", () => {
    const result = decide("d", counts({ a: 2, b: 2 }), SETTINGS);
    expect(result.status).toBe("too-few-docs");
  });

  it("counts distinct docs, not docs summed over values (3 docs, 2 values each)", () => {
    const values = new Map<string, ValueCount>([
      ["a", { observations: 3, docs: 3, weight: 3 }],
      ["b", { observations: 3, docs: 3, weight: 3 }],
    ]);
    // Summed over values this is 6 docs and "no clear convention".
    const few = decideDimension("d", values, SETTINGS, 3);
    expect(few.status).toBe("too-few-docs");
    expect(few.docs).toBe(3);
    const enough = decideDimension("d", values, SETTINGS, 5);
    expect(enough.status).toBe("no-clear-convention");
    expect(enough.docs).toBe(5);
  });

  it("still needs the winner in minDocs docs", () => {
    const values = new Map<string, ValueCount>([
      ["a", { observations: 20, docs: 2, weight: 20 }],
      ["b", { observations: 1, docs: 4, weight: 1 }],
    ]);
    expect(decideDimension("d", values, SETTINGS, 5).status).toBe(
      "too-few-docs",
    );
    const wins = new Map<string, ValueCount>([
      ["a", { observations: 20, docs: 5, weight: 20 }],
      ["b", { observations: 1, docs: 1, weight: 1 }],
    ]);
    expect(decideDimension("d", wins, SETTINGS, 5).winner).toBe("a");
  });

  it("sorts by observations, then docs, then name", () => {
    const values = new Map<string, ValueCount>([
      ["z", { observations: 3, docs: 3, weight: 3 }],
      ["b", { observations: 3, docs: 2, weight: 3 }],
      ["a", { observations: 3, docs: 2, weight: 3 }],
      ["top", { observations: 9, docs: 1, weight: 9 }],
    ]);
    const result = decide("d", values, SETTINGS);
    expect(result.values.map((v) => v.value)).toEqual(["top", "z", "a", "b"]);
    expect(result.totalObservations).toBe(18);
    expect(result.values[0]?.share).toBe(0.5);
  });

  it("cuts the list at MAX_VALUES_SHOWN and sums the rest", () => {
    const entries: Record<string, number> = {};
    for (let i = 0; i < MAX_VALUES_SHOWN + 3; i++) {
      entries[`v${String(100 - i)}`] = 100 - i;
    }
    const result = decide("d", counts(entries), SETTINGS);
    expect(result.values).toHaveLength(MAX_VALUES_SHOWN);
    expect(result.otherValues).toBe(3);
    expect(result.otherObservations).toBe(
      100 -
        MAX_VALUES_SHOWN +
        (100 - MAX_VALUES_SHOWN - 1) +
        (100 - MAX_VALUES_SHOWN - 2),
    );
    expect(result.values.every((v) => v.evidence.length === 0)).toBe(true);
  });

  it("handles an empty value map", () => {
    const result = decide("d", new Map(), SETTINGS);
    expect(result.status).toBe("too-few-docs");
    expect(result.values).toEqual([]);
  });
});

describe("buildHouseStyleReport", () => {
  it("takes the recency from the index", () => {
    const index = makeIndex(scope(10, { a: counts({ x: 5 }) }), {});
    expect(
      buildHouseStyleReport(index, config(), COMMITTED_AT, []).recency,
    ).toEqual(index.recency);
    const equal: BuiltIndex = {
      ...index,
      recency: { kind: "equal", reason: "shallow-clone" },
    };
    expect(
      buildHouseStyleReport(equal, config(), COMMITTED_AT, []).recency,
    ).toEqual({ kind: "equal", reason: "shallow-clone" });
  });

  it("takes each dimension's distinct docs from the scope counts", () => {
    const index = makeIndex(
      scope(10, { a: counts({ x: 3, y: 3 }), b: counts({ x: 5 }) }, { a: 4 }),
      { t: docType(6, { c: counts({ x: 3, y: 3 }) }) },
    );
    const report = buildHouseStyleReport(index, config(), COMMITTED_AT, []);
    const a = report.repo.dimensions.find((d) => d.dimension === "a");
    expect(a?.docs).toBe(4);
    expect(a?.status).toBe("too-few-docs");
    expect(report.repo.dimensions.find((d) => d.dimension === "b")?.docs).toBe(
      5,
    );
    const missing = makeIndex({
      docs: 10,
      dimensions: new Map([["a", counts({ x: 9 })]]),
      dimensionDocs: new Map(),
    });
    const none = buildHouseStyleReport(missing, config(), COMMITTED_AT, []);
    expect(none.repo.dimensions[0]?.docs).toBe(0);
    expect(none.repo.dimensions[0]?.status).toBe("too-few-docs");
  });

  it("gives common sections a display name with proper noun capitals", () => {
    const forms = new Map([
      ["gitlab", "GitLab"],
      ["ssh", "SSH"],
    ]);
    const index = makeIndex(
      scope(10, {
        [SECTIONS_DIMENSION]: counts({
          "gitlab runner": 9,
          "use ssh keys": 8,
          "(ssh)": 7,
          "what's next": 6,
          "gitlab's api": 5,
          "gitlab\u2019s api": 5,
          "plain words": 5,
          'x {{% heading "ssh" %}}': 5,
          '{{% heading "gitlab" %}}': 10,
        }),
      }),
      {},
      0,
      forms,
    );
    const sections = buildHouseStyleReport(index, config(), COMMITTED_AT, [])
      .repo.commonSections;
    const display = new Map(sections.map((s) => [s.name, s.displayName]));
    expect(display.get("gitlab runner")).toBe("GitLab runner");
    expect(display.get("use ssh keys")).toBe("Use SSH keys");
    // Edge punctuation stays around the form.
    expect(display.get("(ssh)")).toBe("(SSH)");
    expect(display.get("what's next")).toBe("What's next");
    // properNounKey drops the possessive; the display keeps it.
    expect(display.get("gitlab's api")).toBe("GitLab's api");
    expect(display.get("gitlab\u2019s api")).toBe("GitLab\u2019s api");
    expect(display.get("plain words")).toBe("Plain words");
    // The unknown Hugo heading form is left exactly as it is.
    expect(display.get('{{% heading "gitlab" %}}')).toBe(
      '{{% heading "gitlab" %}}',
    );
  });

  it("uses the display name in doc types too", () => {
    const forms = new Map([["gitlab", "GitLab"]]);
    const index = makeIndex(
      scope(20, {}),
      { t: docType(6, { [SECTIONS_DIMENSION]: counts({ "gitlab ci": 6 }) }) },
      0,
      forms,
    );
    const report = buildHouseStyleReport(index, config(), COMMITTED_AT, []);
    expect(report.docTypes[0]?.commonSections[0]?.displayName).toBe(
      "GitLab ci",
    );
  });

  it("lists dimensions by name, without sections", () => {
    const index = makeIndex(
      scope(10, {
        b: counts({ x: 10 }),
        a: counts({ x: 10 }),
        [SECTIONS_DIMENSION]: counts({ intro: 10 }),
      }),
    );
    const report = buildHouseStyleReport(index, config(), COMMITTED_AT, []);
    expect(report.repo.dimensions.map((d) => d.dimension)).toEqual(["a", "b"]);
    expect(report.conventionCount).toBe(2);
  });

  it("lists common sections by docs then name", () => {
    const index = makeIndex(
      scope(20, {
        [SECTIONS_DIMENSION]: counts({
          zeta: 10,
          alpha: 10,
          big: 15,
          rare: 4,
          low: 1,
        }),
      }),
    );
    const sections = buildHouseStyleReport(index, config(), COMMITTED_AT, [])
      .repo.commonSections;
    expect(sections.map((s) => s.name)).toEqual(["big", "alpha", "zeta"]);
    expect(sections[0]?.share).toBe(0.75);
  });

  it("needs the 10% share and minDocs for a section", () => {
    const index = makeIndex(
      scope(100, {
        [SECTIONS_DIMENSION]: counts({ ten: 10, nine: 9, few: 4 }),
      }),
    );
    const sections = buildHouseStyleReport(index, config(), COMMITTED_AT, [])
      .repo.commonSections;
    expect(sections.map((s) => s.name)).toEqual(["ten"]);
  });

  it("caps sections at MAX_SECTIONS_SHOWN", () => {
    const entries: Record<string, number> = {};
    for (let i = 0; i < MAX_SECTIONS_SHOWN + 4; i++) {
      entries[`s${String(i).padStart(2, "0")}`] = 8;
    }
    const index = makeIndex(
      scope(10, { [SECTIONS_DIMENSION]: counts(entries) }),
    );
    const sections = buildHouseStyleReport(index, config(), COMMITTED_AT, [])
      .repo.commonSections;
    expect(sections).toHaveLength(MAX_SECTIONS_SHOWN);
    expect(sections[0]?.name).toBe("s00");
  });

  it("copies prod, settings and totals", () => {
    const index = makeIndex(scope(30, {}), {}, 7);
    const report = buildHouseStyleReport(
      index,
      config({
        docTypes: { frontmatterKey: "type", rules: [] },
      }),
      COMMITTED_AT,
      [],
    );
    expect(report.prod).toEqual({
      branch: "main",
      ref: "refs/remotes/origin/main",
      commit: "abc123",
      committedAt: COMMITTED_AT,
    });
    expect(report.settings).toEqual({
      threshold: 0.8,
      minDocs: 5,
      docTypeMinDocs: 5,
      frontmatterKey: "type",
    });
    expect(report.totals).toEqual({
      listedDocs: 40,
      analysedDocs: 30,
      skipped: 1,
      nonEnglish: 2,
      tooLarge: 3,
      missing: 4,
      untypedDocs: 7,
    });
    expect(report.tooFewDocs).toBeUndefined();
    expect(report.evidenceUnavailableDocs).toBe(0);
  });

  it("sets tooFewDocs when analysed docs are below minDocs", () => {
    const report = buildHouseStyleReport(
      makeIndex(scope(4, {})),
      config(),
      COMMITTED_AT,
      [],
    );
    expect(report.tooFewDocs).toEqual({ found: 4, needed: 5 });
    const enough = buildHouseStyleReport(
      makeIndex(scope(5, {})),
      config(),
      COMMITTED_AT,
      [],
    );
    expect(enough.tooFewDocs).toBeUndefined();
  });

  it("counts only repo conventions", () => {
    const index = makeIndex(
      scope(10, {
        a: counts({ x: 10 }),
        b: counts({ x: 5, y: 5 }),
        c: counts({ x: 1 }),
      }),
    );
    const report = buildHouseStyleReport(index, config(), COMMITTED_AT, []);
    expect(report.conventionCount).toBe(1);
  });
});

describe("doc types", () => {
  it("orders by docs then name and numbers rules from 1", () => {
    const rules = [
      { type: "guide", include: ["a/**"] },
      { type: "guide", include: ["b/**"] },
    ];
    const index = makeIndex(scope(30, {}), {
      beta: docType(6, {}),
      alpha: docType(6, {}),
      guide: docType(
        9,
        {},
        {
          frontmatter: 2,
          folder: 1,
          rules: new Map([
            [1, 4],
            [0, 2],
            [7, 1],
          ]),
        },
      ),
    });
    const report = buildHouseStyleReport(
      index,
      config({ docTypes: { frontmatterKey: undefined, rules } }),
      COMMITTED_AT,
      [],
    );
    expect(report.docTypes.map((t) => t.type)).toEqual([
      "guide",
      "alpha",
      "beta",
    ]);
    expect(report.docTypes[0]?.assignedBy).toEqual({
      frontmatter: 2,
      folder: 1,
      rules: [
        { rule: 1, include: ["a/**"], docs: 2 },
        { rule: 2, include: ["b/**"], docs: 4 },
        { rule: 8, include: [], docs: 1 },
      ],
    });
  });

  it("uses own counts at the docTypeMinDocs boundary", () => {
    const dims = {
      [SECTIONS_DIMENSION]: counts({ intro: 5 }),
      d: counts({ y: 5 }),
    };
    const index = makeIndex(scope(30, { d: counts({ x: 30 }) }), {
      five: docType(5, dims),
      four: docType(4, dims),
    });
    const report = buildHouseStyleReport(index, config(), COMMITTED_AT, []);
    const five = report.docTypes.find((t) => t.type === "five");
    const four = report.docTypes.find((t) => t.type === "four");
    expect(five?.ownCounts).toBe(true);
    expect(five?.differences).toHaveLength(1);
    expect(five?.commonSections.map((s) => s.name)).toEqual(["intro"]);
    expect(four?.ownCounts).toBe(false);
    expect(four?.differences).toEqual([]);
    expect(four?.commonSections).toEqual([]);
  });

  function differencesFor(
    repoDims: Record<string, Map<string, ValueCount>>,
    typeDims: Record<string, Map<string, ValueCount>>,
  ): string[] {
    const index = makeIndex(scope(50, repoDims), {
      t: docType(10, typeDims),
    });
    const report = buildHouseStyleReport(index, config(), COMMITTED_AT, []);
    return (report.docTypes[0]?.differences ?? []).map((d) => d.dimension);
  }

  it("keeps a dimension where the winner differs", () => {
    expect(
      differencesFor({ d: counts({ x: 20 }) }, { d: counts({ y: 10 }) }),
    ).toEqual(["d"]);
  });

  it("keeps a dimension where the status differs", () => {
    expect(
      differencesFor({ d: counts({ x: 20 }) }, { d: counts({ x: 5, y: 5 }) }),
    ).toEqual(["d"]);
  });

  it("keeps a dimension where only the status differs", () => {
    expect(
      differencesFor({ d: counts({ x: 2 }) }, { d: counts({ y: 5, z: 5 }) }),
    ).toEqual(["d"]);
  });

  it("keeps a convention the repo has no value for", () => {
    expect(differencesFor({}, { d: counts({ y: 10 }) })).toEqual(["d"]);
  });

  it("ignores a type dimension without a convention when the repo lacks it", () => {
    expect(differencesFor({}, { d: counts({ y: 5, z: 5 }) })).toEqual([]);
  });

  it("ignores a type dimension with too few docs", () => {
    expect(
      differencesFor({ d: counts({ x: 20 }) }, { d: counts({ y: 2 }) }),
    ).toEqual([]);
  });

  it("leaves out a dimension with the same result as the repo", () => {
    expect(
      differencesFor(
        { d: counts({ x: 20 }), e: counts({ x: 20 }) },
        { d: counts({ x: 10 }), e: counts({ y: 10 }) },
      ),
    ).toEqual(["e"]);
  });

  it("sorts differences by dimension name", () => {
    expect(
      differencesFor({}, { b: counts({ y: 10 }), a: counts({ y: 10 }) }),
    ).toEqual(["a", "b"]);
  });

  it("does not find inherited names as repo dimensions", () => {
    // A plain-object lookup would find Object.prototype members and call the
    // type's split a difference from them.
    expect(
      differencesFor(
        {},
        {
          constructor: counts({ y: 5, z: 5 }),
          ["__proto__"]: counts({ y: 5, z: 5 }),
          toString: counts({ y: 5, z: 5 }),
        },
      ),
    ).toEqual([]);
  });

  it("treats names like __proto__ and constructor as plain names", () => {
    const index = makeIndex(
      scope(30, {
        ["__proto__"]: counts({ ["__proto__"]: 20, constructor: 1 }),
      }),
      {
        ["__proto__"]: docType(10, {
          constructor: counts({ ["__proto__"]: 10 }),
        }),
        constructor: docType(6, {}),
      },
    );
    const report = buildHouseStyleReport(index, config(), COMMITTED_AT, []);
    expect(report.docTypes.map((t) => t.type)).toContain("__proto__");
    expect(report.docTypes.map((t) => t.type)).toContain("constructor");
    const proto = report.docTypes.find((t) => t.type === "__proto__");
    expect(proto?.differences[0]?.dimension).toBe("constructor");
    expect(proto?.differences[0]?.winner).toBe("__proto__");
    const requests = listEvidenceRequests(report);
    expect(requests.map((r) => r.value)).toContain("__proto__");
  });
});

function hand(
  status: "convention" | "no-clear-convention" | "too-few-docs",
  dimension: string,
  values: string[],
  winner?: string,
) {
  return {
    dimension,
    status,
    winner,
    totalObservations: 10,
    docs: 10,
    values: values.map((value) => ({
      value,
      observations: 1,
      docs: 1,
      share: 0.1,
      evidence: [],
      spelling: undefined,
    })),
    otherValues: 0,
    otherObservations: 0,
  };
}

function handReport(): HouseStyleReport {
  const base = buildHouseStyleReport(
    makeIndex(scope(30, {})),
    config(),
    COMMITTED_AT,
    [],
  );
  return {
    ...base,
    repo: {
      docs: 30,
      commonSections: [
        { name: "intro", displayName: "Intro", docs: 20, share: 0.6 },
      ],
      dimensions: [
        hand("convention", "a", ["w", "x"], "w"),
        hand("no-clear-convention", "b", ["p", "q", "r"]),
        hand("no-clear-convention", "c", ["only"]),
        hand("too-few-docs", "d", ["m"]),
      ],
    },
    docTypes: [
      {
        type: "guide",
        docs: 9,
        assignedBy: { frontmatter: 0, folder: 0, rules: [] },
        ownCounts: true,
        differences: [hand("convention", "e", ["g1", "g2"], "g2")],
        commonSections: [],
      },
    ],
  };
}

const REPO = { kind: "repo" } as const;

describe("listEvidenceRequests", () => {
  it("asks per status, repo first then doc types", () => {
    const expected: EvidenceRequest[] = [
      { scope: REPO, dimension: "a", value: "w" },
      { scope: REPO, dimension: "b", value: "p" },
      { scope: REPO, dimension: "b", value: "q" },
      { scope: REPO, dimension: "c", value: "only" },
      {
        scope: { kind: "doc-type", type: "guide" },
        dimension: "e",
        value: "g2",
      },
    ];
    expect(listEvidenceRequests(handReport())).toEqual(expected);
  });

  it("asks for nothing when there are no dimensions", () => {
    const report = buildHouseStyleReport(
      makeIndex(scope(3, {})),
      config(),
      COMMITTED_AT,
      [],
    );
    expect(listEvidenceRequests(report)).toEqual([]);
  });
});

describe("attachEvidence", () => {
  function collector(unavailable: number): CollectedEvidence {
    return {
      unavailableDocs: unavailable,
      getSpelling: () => undefined,
      get(request) {
        const where =
          request.scope.kind === "repo" ? "repo" : request.scope.type;
        return [
          {
            file: `${where}/${request.dimension}/${request.value}.md`,
            line: 1,
          },
        ];
      },
    };
  }

  it("fills only requested values and sets the unavailable count", () => {
    const report = attachEvidence(handReport(), collector(3));
    const byName = new Map(report.repo.dimensions.map((d) => [d.dimension, d]));
    expect(byName.get("a")?.values.map((v) => v.evidence.length)).toEqual([
      1, 0,
    ]);
    expect(byName.get("a")?.values[0]?.evidence[0]?.file).toBe("repo/a/w.md");
    expect(byName.get("b")?.values.map((v) => v.evidence.length)).toEqual([
      1, 1, 0,
    ]);
    expect(byName.get("d")?.values[0]?.evidence).toEqual([]);
    const typed = report.docTypes[0]?.differences[0];
    expect(typed?.values.map((v) => v.evidence.length)).toEqual([0, 1]);
    expect(typed?.values[1]?.evidence[0]?.file).toBe("guide/e/g2.md");
    expect(report.evidenceUnavailableDocs).toBe(3);
  });

  it("sets the spelling from the collector on requested values", () => {
    const collected: CollectedEvidence = {
      ...collector(0),
      getSpelling: (request) =>
        request.value === "w" ? "> [!note]" : undefined,
    };
    const report = attachEvidence(handReport(), collected);
    const a = report.repo.dimensions.find((d) => d.dimension === "a");
    expect(a?.values.map((v) => v.spelling)).toEqual(["> [!note]", undefined]);
  });

  it("does not change the input report", () => {
    const input = handReport();
    const before = structuredClone(input);
    const output = attachEvidence(input, collector(2));
    expect(input).toEqual(before);
    expect(output).not.toBe(input);
  });
});

describe("decideDimension with recency weights", () => {
  function weighted(
    entries: Record<
      string,
      readonly [observations: number, docs: number, weight: number]
    >,
  ): Map<string, ValueCount> {
    return new Map(
      Object.entries(entries).map(([value, [observations, docs, weight]]) => [
        value,
        { observations, docs, weight },
      ]),
    );
  }

  it("lets fewer, newer uses win over more, older ones", () => {
    // 6 old uses at weight 0.25 against 4 new uses at weight 1.
    const values = weighted({ old: [6, 6, 1.5], fresh: [4, 4, 4] });
    const result = decide("d", values, { threshold: 0.7, minDocs: 4 });
    expect(result.status).toBe("convention");
    expect(result.winner).toBe("fresh");
    expect(result.values.map((v) => v.value)).toEqual(["fresh", "old"]);
    expect(result.values[0]?.share).toBeCloseTo(4 / 5.5);
    expect(result.values[1]?.share).toBeCloseTo(1.5 / 5.5);
  });

  it("keeps observations, docs and totals as whole raw counts", () => {
    const values = weighted({ old: [6, 6, 1.5], fresh: [4, 4, 4] });
    const result = decide("d", values, { threshold: 0.7, minDocs: 4 });
    expect(result.totalObservations).toBe(10);
    expect(result.docs).toBe(10);
    expect(result.values.map((v) => [v.observations, v.docs])).toEqual([
      [4, 4],
      [6, 6],
    ]);
    expect(result.otherObservations).toBe(0);
  });

  it("passes the threshold by weighted share when the raw share is under it", () => {
    const values = weighted({ a: [6, 6, 6], b: [4, 4, 0.4] });
    const result = decide("d", values, SETTINGS);
    expect(result.status).toBe("convention");
    expect(result.winner).toBe("a");
  });

  it("fails the threshold by weighted share when the raw share is over it", () => {
    const values = weighted({ a: [9, 9, 3], b: [1, 1, 1] });
    const result = decide("d", values, SETTINGS);
    expect(result.status).toBe("no-clear-convention");
    expect(result.winner).toBeUndefined();
  });

  it("calls weights within the allowance a tie, and a clear gap a win", () => {
    const settings = { threshold: 0.4, minDocs: 5 };
    const tie = weighted({ a: [6, 6, 3], b: [6, 6, 3 * (1 - 1e-10)] });
    expect(decide("d", tie, settings).status).toBe("no-clear-convention");
    const gap = weighted({ a: [6, 6, 3], b: [6, 6, 3 * (1 - 1e-6)] });
    expect(decide("d", gap, settings).winner).toBe("a");
  });

  it("breaks equal weights by observations, then docs, then value", () => {
    const values = weighted({ z: [3, 3, 2], b: [4, 2, 2], c: [4, 1, 2] });
    const result = decide("d", values, SETTINGS);
    expect(result.values.map((v) => v.value)).toEqual(["b", "c", "z"]);
  });

  it("gives a share of 0 when the total weight is 0", () => {
    const values = weighted({ a: [3, 6, 0] });
    const result = decide("d", values, SETTINGS);
    expect(result.values[0]?.share).toBe(0);
    expect(result.status).toBe("no-clear-convention");
  });

  it("counts whole docs for minDocs, not weight", () => {
    // The top value has all the weight but only 2 docs.
    const values = weighted({ a: [20, 2, 20], b: [1, 4, 0.1] });
    const result = decideDimension("d", values, SETTINGS, 6);
    expect(result.status).toBe("too-few-docs");
    expect(result.winner).toBeUndefined();
  });
});

describe("buildHouseStyleReport with a chosen term", () => {
  const groups: VariantGroup[] = [
    {
      id: "project",
      kind: "synonym",
      variants: ["workspace", "project"],
      source: "team",
      preferred: "project",
    },
  ];
  const old = counts({ workspace: 20 });
  const split = counts({ workspace: 10, project: 10 });
  const index = makeIndex(
    scope(30, { "term.project": old, "term.other": counts({ a: 20 }) }),
    { guide: docType(10, { "term.project": split, "term.other": split }) },
  );

  it("marks the covered check and lists the term", () => {
    const report = buildHouseStyleReport(index, config(), COMMITTED_AT, groups);
    const covered = report.repo.dimensions.find(
      (d) => d.dimension === "term.project",
    );
    expect(covered?.teamChoice).toBe("project");
    expect(covered?.winner).toBe("workspace");
    expect(covered?.status).toBe("convention");
    expect(report.teamTerms.map((term) => term.term)).toEqual(["project"]);
  });

  it("leaves covered checks out of the count and the doc type differences", () => {
    const plain = buildHouseStyleReport(index, config(), COMMITTED_AT, []);
    const report = buildHouseStyleReport(index, config(), COMMITTED_AT, groups);
    expect(plain.conventionCount).toBe(2);
    expect(report.conventionCount).toBe(1);
    const differences = (from: HouseStyleReport) =>
      from.docTypes[0]?.differences.map((d) => d.dimension);
    expect(differences(plain)).toEqual(["term.other", "term.project"]);
    expect(differences(report)).toEqual(["term.other"]);
    expect(plain.teamTerms).toEqual([]);
    for (const d of plain.repo.dimensions) {
      expect(d).not.toHaveProperty("teamChoice");
    }
  });
});
