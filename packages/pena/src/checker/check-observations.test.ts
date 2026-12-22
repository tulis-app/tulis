import { describe, expect, it } from "vitest";
import type { VariantGroup } from "../config/variants-types.js";
import type { Observation } from "../extract/observation.js";
import type {
  DocTypeCounts,
  IndexCounts,
  ScopeCounts,
  ValueCount,
} from "../indexer/aggregate.js";
import { SECTIONS_DIMENSION } from "../report/report-model.js";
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

type Spec = readonly [value: string, observations: number, docs: number];
type DimensionSpec = readonly [
  dimension: string,
  dimensionDocs: number,
  values: readonly Spec[],
];

function scope(docs: number, specs: readonly DimensionSpec[]): ScopeCounts {
  const dimensions = new Map<string, Map<string, ValueCount>>();
  const dimensionDocs = new Map<string, number>();
  for (const [dimension, docCount, values] of specs) {
    const byValue = new Map<string, ValueCount>();
    for (const [value, observations, valueDocs] of values) {
      byValue.set(value, {
        observations,
        docs: valueDocs,
        weight: observations,
      });
    }
    dimensions.set(dimension, byValue);
    dimensionDocs.set(dimension, docCount);
  }
  return { docs, dimensions, dimensionDocs };
}

function counts(
  repo: ScopeCounts,
  types: Readonly<Record<string, ScopeCounts>> = {},
): IndexCounts {
  const docTypes = new Map<string, DocTypeCounts>();
  for (const [name, base] of Object.entries(types)) {
    docTypes.set(name, {
      ...base,
      assignedBy: { frontmatter: 0, folder: 0, rules: new Map() },
    });
  }
  return { repo, docTypes, untypedDocs: 0 };
}

function observe(dimension: string, value: string, line = 1): Observation {
  return {
    dimension,
    value,
    range: { start: line, end: line + 1 },
    line,
    text: "text " + value,
  };
}

const CLEAR: readonly Spec[] = [
  ["sentence", 90, 20],
  ["title", 10, 2],
];
const SPLIT: readonly Spec[] = [
  ["a", 50, 10],
  ["b", 50, 10],
];

describe("checkObservations", () => {
  it("flags each observation that differs from a clear winner", () => {
    const first = observe("h.case", "title", 3);
    const second = observe("h.case", "sentence", 5);
    const third = observe("h.case", "Other", 9);
    const outcome = checkObservations(
      [first, second, third],
      counts(scope(30, [["h.case", 22, CLEAR]])),
      undefined,
      SETTINGS,
    );
    expect(outcome.flags).toHaveLength(2);
    expect(outcome.flags[0]?.observation).toBe(first);
    expect(outcome.flags[1]?.observation).toBe(third);
    expect(outcome.flags.map((flag) => flag.winner)).toEqual([
      "sentence",
      "sentence",
    ]);
    expect(outcome.noClearConvention).toEqual([]);
    expect(outcome.tooFewDocs).toEqual([]);
  });

  it("gives no flag for a matching value", () => {
    const outcome = checkObservations(
      [observe("h.case", "sentence")],
      counts(scope(30, [["h.case", 22, CLEAR]])),
      undefined,
      SETTINGS,
    );
    expect(outcome).toEqual({
      flags: [],
      noClearConvention: [],
      tooFewDocs: [],
    });
  });

  it("compares values exactly, case-sensitive", () => {
    const outcome = checkObservations(
      [observe("h.case", "Sentence")],
      counts(scope(30, [["h.case", 22, CLEAR]])),
      undefined,
      SETTINGS,
    );
    expect(outcome.flags).toHaveLength(1);
  });

  it("lists a split convention once with all the page's observations", () => {
    const observations = [
      observe("h.case", "a", 1),
      observe("h.case", "b", 2),
      observe("h.case", "a", 3),
    ];
    const outcome = checkObservations(
      observations,
      counts(scope(30, [["h.case", 20, SPLIT]])),
      undefined,
      SETTINGS,
    );
    expect(outcome.flags).toEqual([]);
    expect(outcome.noClearConvention).toHaveLength(1);
    expect(outcome.noClearConvention[0]?.observations).toEqual(observations);
    expect(outcome.noClearConvention[0]?.verdict.decision.status).toBe(
      "no-clear-convention",
    );
  });

  it("treats a tie at the top as no clear convention", () => {
    const outcome = checkObservations(
      [observe("h.case", "a")],
      counts(
        scope(30, [
          [
            "h.case",
            20,
            [
              ["a", 90, 10],
              ["b", 90, 10],
              ["c", 1, 1],
            ],
          ],
        ]),
      ),
      undefined,
      SETTINGS,
    );
    expect(outcome.flags).toEqual([]);
    expect(outcome.noClearConvention).toHaveLength(1);
  });

  it("puts a dimension prod never saw in tooFewDocs", () => {
    const observation = observe("new.dim", "x");
    const outcome = checkObservations(
      [observation],
      counts(scope(30, [["h.case", 22, CLEAR]])),
      undefined,
      SETTINGS,
    );
    expect(outcome.flags).toEqual([]);
    expect(outcome.tooFewDocs).toHaveLength(1);
    expect(outcome.tooFewDocs[0]?.verdict.dimension).toBe("new.dim");
    expect(outcome.tooFewDocs[0]?.observations).toEqual([observation]);
  });

  it("skips shape.sections entirely", () => {
    const outcome = checkObservations(
      [observe(SECTIONS_DIMENSION, "intro"), observe(SECTIONS_DIMENSION, "x")],
      counts(scope(30, [[SECTIONS_DIMENSION, 22, [["intro", 90, 20]]]])),
      undefined,
      SETTINGS,
    );
    expect(outcome).toEqual({
      flags: [],
      noClearConvention: [],
      tooFewDocs: [],
    });
  });

  it("returns nothing for no observations", () => {
    expect(
      checkObservations([], counts(scope(0, [])), undefined, SETTINGS),
    ).toEqual({ flags: [], noClearConvention: [], tooFewDocs: [] });
  });

  it("keeps flag order and sorts the undecided lists by dimension", () => {
    const observations = [
      observe("z.split", "a", 1),
      observe("b.case", "x", 2),
      observe("y.unseen", "q", 3),
      observe("a.case", "x", 4),
      observe("a.split", "a", 5),
      observe("b.unseen", "q", 6),
    ];
    const outcome = checkObservations(
      observations,
      counts(
        scope(30, [
          ["z.split", 20, SPLIT],
          ["a.split", 20, SPLIT],
          ["b.case", 22, CLEAR],
          ["a.case", 22, CLEAR],
        ]),
      ),
      undefined,
      SETTINGS,
    );
    expect(outcome.flags.map((flag) => flag.observation.line)).toEqual([2, 4]);
    expect(
      outcome.noClearConvention.map((entry) => entry.verdict.dimension),
    ).toEqual(["a.split", "z.split"]);
    expect(outcome.tooFewDocs.map((entry) => entry.verdict.dimension)).toEqual([
      "b.unseen",
      "y.unseen",
    ]);
  });

  it("sorts dimensions by code unit, not locale", () => {
    const outcome = checkObservations(
      [observe("a.x", "q"), observe("B.x", "q")],
      counts(scope(30, [])),
      undefined,
      SETTINGS,
    );
    expect(outcome.tooFewDocs.map((entry) => entry.verdict.dimension)).toEqual([
      "B.x",
      "a.x",
    ]);
  });

  it("decides each dimension once and shares the verdict", () => {
    const outcome = checkObservations(
      [
        observe("h.case", "title", 1),
        observe("h.case", "Other", 2),
        observe("h.case", "sentence", 3),
      ],
      counts(scope(30, [["h.case", 22, CLEAR]])),
      undefined,
      SETTINGS,
    );
    expect(outcome.flags).toHaveLength(2);
    expect(outcome.flags[0]?.verdict).toBe(outcome.flags[1]?.verdict);
  });

  it("decides one check on the doc type and another on repo in one page", () => {
    const typed = scope(10, [
      ["h.case", 10, [["title", 20, 10]]],
      ["s.start", 2, [["verb", 2, 2]]],
    ]);
    const repo = scope(40, [
      ["h.case", 30, CLEAR],
      ["s.start", 30, [["noun", 50, 20]]],
    ]);
    const outcome = checkObservations(
      [observe("h.case", "sentence", 1), observe("s.start", "verb", 2)],
      counts(repo, { tutorial: typed }),
      "tutorial",
      SETTINGS,
    );
    expect(outcome.flags).toHaveLength(2);
    const [caseFlag, startFlag] = outcome.flags;
    expect(caseFlag?.winner).toBe("title");
    expect(caseFlag?.verdict.scope).toEqual({
      kind: "doc-type",
      docType: "tutorial",
    });
    expect(startFlag?.winner).toBe("noun");
    expect(startFlag?.verdict.scope).toEqual({
      kind: "repo",
      reason: "too-few-docs-in-doc-type",
    });
  });

  it("does not change its inputs", () => {
    const observations = [observe("h.case", "title")];
    const input = counts(scope(30, [["h.case", 22, CLEAR]]));
    const before = JSON.stringify(observations);
    checkObservations(observations, input, undefined, SETTINGS);
    expect(JSON.stringify(observations)).toBe(before);
    expect(input.repo.dimensions.get("h.case")?.size).toBe(2);
  });
});

describe("checkObservations with a report-only check", () => {
  const TAGGED: readonly Spec[] = [
    ["present", 90, 20],
    ["missing", 10, 2],
  ];

  it("never flags a report-only value, and still flags another check", () => {
    const outcome = checkObservations(
      [
        observe("code.lang-tag", "missing", 3),
        observe("code.fence", "tilde", 5),
      ],
      counts(
        scope(30, [
          ["code.lang-tag", 22, [["present", 100, 22]]],
          [
            "code.fence",
            22,
            [
              ["backtick", 90, 20],
              ["tilde", 10, 2],
            ],
          ],
        ]),
      ),
      undefined,
      SETTINGS,
    );
    expect(outcome.flags).toHaveLength(1);
    expect(outcome.flags[0]?.observation.dimension).toBe("code.fence");
    expect(outcome.noClearConvention).toEqual([]);
    expect(outcome.tooFewDocs).toEqual([]);
  });

  it("gives a report-only dimension with a clear mixed convention no flag", () => {
    const outcome = checkObservations(
      [observe("code.lang-tag", "missing")],
      counts(scope(30, [["code.lang-tag", 22, TAGGED]])),
      undefined,
      SETTINGS,
    );
    expect(outcome).toEqual({
      flags: [],
      noClearConvention: [],
      tooFewDocs: [],
    });
  });

  it("does not list a report-only dimension as undecided", () => {
    const outcome = checkObservations(
      [observe("code.lang-tag", "missing"), observe("h.case", "a")],
      counts(
        scope(30, [
          ["code.lang-tag", 20, SPLIT],
          ["h.case", 20, SPLIT],
        ]),
      ),
      undefined,
      SETTINGS,
    );
    expect(
      outcome.noClearConvention.map((entry) => entry.verdict.dimension),
    ).toEqual(["h.case"]);

    const few = checkObservations(
      [observe("code.lang-tag", "missing")],
      counts(scope(30, [["code.lang-tag", 2, [["present", 2, 2]]]])),
      undefined,
      SETTINGS,
    );
    expect(few.tooFewDocs).toEqual([]);
  });
});

describe("checkObservations with a chosen term", () => {
  function chosen(
    id: string,
    variants: string[],
    preferred: string,
  ): VariantGroup {
    return { id, kind: "synonym", variants, source: "team", preferred };
  }

  function withGroups(...groups: VariantGroup[]) {
    return {
      ...SETTINGS,
      confidence: { ...SETTINGS.confidence, groups },
    };
  }

  const PROJECT = chosen("project", ["workspace", "project"], "project");
  const AGAINST: readonly Spec[] = [
    ["workspace", 90, 20],
    ["project", 10, 2],
  ];
  const HALF: readonly Spec[] = [
    ["workspace", 50, 10],
    ["project", 50, 10],
  ];
  const FEW: readonly Spec[] = [["workspace", 2, 2]];
  const old = observe("term.project", "workspace", 3);
  const own = observe("term.project", "project", 5);

  it.each([
    ["a clear opposite convention", "convention", [22, AGAINST]],
    ["a split", "no-clear-convention", [20, HALF]],
    ["too few docs", "too-few-docs", [2, FEW]],
    ["no counts at all", "too-few-docs", undefined],
  ] as const)("wins against %s", (_name, status, entry) => {
    const specs: DimensionSpec[] =
      entry === undefined ? [] : [["term.project", entry[0], entry[1]]];
    const outcome = checkObservations(
      [old, own],
      counts(scope(30, specs)),
      undefined,
      withGroups(PROJECT),
    );
    expect(outcome.flags).toHaveLength(1);
    const [flag] = outcome.flags;
    expect(flag?.observation).toBe(old);
    expect(flag?.winner).toBe("project");
    expect(flag?.verdict.teamChoice).toBe("project");
    expect(flag?.verdict.decision.status).toBe(status);
    expect(flag?.confidence).toEqual({
      score: 1,
      level: "strong",
      inputs: [],
    });
    expect(outcome.noClearConvention).toEqual([]);
    expect(outcome.tooFewDocs).toEqual([]);
  });

  it("leaves the other checks on the page as they were", () => {
    const page = [
      observe("h.case", "title", 1),
      old,
      observe("h.split", "a", 7),
      observe("h.new", "a", 9),
    ];
    const repo = counts(
      scope(30, [
        ["h.case", 22, CLEAR],
        ["h.split", 20, SPLIT],
        ["term.project", 22, AGAINST],
      ]),
    );
    const plain = checkObservations(page, repo, undefined, SETTINGS);
    const outcome = checkObservations(
      page,
      repo,
      undefined,
      withGroups(PROJECT),
    );
    expect(plain.flags.map((flag) => flag.observation)).toEqual([page[0]]);
    expect(outcome.flags.map((flag) => flag.observation)).toEqual([
      page[0],
      old,
    ]);
    expect(outcome.flags[0]).toEqual(plain.flags[0]);
    expect(outcome.flags[0]?.verdict).not.toHaveProperty("teamChoice");
    expect(outcome.noClearConvention).toEqual(plain.noClearConvention);
    expect(outcome.tooFewDocs).toEqual(plain.tooFewDocs);
  });

  const REAL_TIME = chosen(
    "real-time",
    ["real-time", "real time"],
    "real-time",
  );
  const PLACE = "term.real-time.elsewhere";

  it("leaves 'elsewhere' to the counts for a hyphenated choice: flagged", () => {
    const use = observe(PLACE, "real-time");
    const specs: readonly Spec[] = [
      ["real time", 90, 20],
      ["real-time", 10, 2],
    ];
    const outcome = checkObservations(
      [use],
      counts(scope(30, [[PLACE, 22, specs]])),
      undefined,
      withGroups(REAL_TIME),
    );
    expect(outcome.flags.map((flag) => flag.winner)).toEqual(["real time"]);
    expect(outcome.flags[0]?.verdict).not.toHaveProperty("teamChoice");
  });

  it("leaves 'elsewhere' to the counts for a hyphenated choice: not flagged", () => {
    const use = observe(PLACE, "real time");
    const outcome = checkObservations(
      [use],
      counts(scope(30, [])),
      undefined,
      withGroups(REAL_TIME),
    );
    expect(outcome.flags).toEqual([]);
    expect(outcome.tooFewDocs).toHaveLength(1);
  });

  const HIDING = new Map([
    ["term.project", 9],
    ["h.case", 9],
  ]);

  it.each([
    ["no docs", {}],
    ["cut-offs above 1", { cutoffs: { strong: 2, hint: 1.5 } }],
    ["5 or more dismissals", { dismissals: HIDING }],
  ])("is strong with %s", (_name, extra) => {
    const settings = withGroups(PROJECT);
    const outcome = checkObservations([old], counts(scope(0, [])), undefined, {
      ...settings,
      confidence: { ...settings.confidence, ...extra },
    });
    expect(outcome.flags.map((flag) => flag.confidence)).toEqual([
      { score: 1, level: "strong", inputs: [] },
    ]);
  });

  it("still hides another check with the same dismissals", () => {
    const settings = withGroups(PROJECT);
    const outcome = checkObservations(
      [observe("h.case", "title"), old],
      counts(scope(30, [["h.case", 22, CLEAR]])),
      undefined,
      {
        ...settings,
        confidence: { ...settings.confidence, dismissals: HIDING },
      },
    );
    expect(outcome.flags.map((flag) => flag.confidence.level)).toEqual([
      "hidden",
      "strong",
    ]);
  });
});
