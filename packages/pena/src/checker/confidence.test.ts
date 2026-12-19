import { describe, expect, it } from "vitest";
import type { ConfidenceWeights } from "../config/config-types.js";
import type {
  SynonymGroup,
  VariantGroup,
  VerbNounGroup,
} from "../config/variants-types.js";
import type { GroupSwaps, SwapDirection } from "../history/history-model.js";
import type { Recency } from "../indexer/recency-model.js";
import type { ReportValue } from "../report/report-model.js";
import type { NearMatch } from "../templates/template-types.js";
import type { CheckVerdict } from "./check-model.js";
import {
  FULL_CONFIDENCE_DOCS,
  RECENCY_TREND_SCALE,
  levelFor,
  scoreRewrite,
  scoreVerdict,
  type ConfidenceContext,
} from "./confidence.js";
import { DEFAULT_LEVEL_CUTOFFS } from "./confidence-model.js";

const DEFAULT_WEIGHTS: ConfidenceWeights = {
  share: 0.4,
  docs: 0.2,
  recency: 0.2,
  history: 0.2,
};

const EQUAL: Recency = { kind: "equal", reason: "no-history" };
const WEIGHTED: Recency = {
  kind: "weighted",
  halfLifeDays: 730,
  complete: true,
};

const SYNONYM: SynonymGroup = {
  id: "sign-in",
  kind: "synonym",
  variants: ["log in", "sign in", "login"],
  source: "seed",
};
const VERB_NOUN: VerbNounGroup = {
  id: "log-in",
  kind: "verb-noun",
  noun: "login",
  verb: "log in",
  source: "seed",
};

function context(
  overrides: Partial<ConfidenceContext> = {},
): ConfidenceContext {
  return {
    weights: DEFAULT_WEIGHTS,
    threshold: 0.8,
    minDocs: 5,
    recency: EQUAL,
    groups: [SYNONYM, VERB_NOUN],
    ...overrides,
  };
}

/** Counts only the named inputs: the others get weight 0. */
function only(...names: (keyof ConfidenceWeights)[]): ConfidenceWeights {
  return {
    share: names.includes("share") ? 1 : 0,
    docs: names.includes("docs") ? 1 : 0,
    recency: names.includes("recency") ? 1 : 0,
    history: names.includes("history") ? 1 : 0,
  };
}

interface VerdictSpec {
  readonly dimension?: string;
  readonly winner?: string;
  readonly share?: number;
  readonly docs?: number;
  readonly observations?: number;
  readonly total?: number;
  readonly status?: "convention" | "no-clear-convention" | "too-few-docs";
  readonly omitWinner?: boolean;
}

function value(
  name: string,
  share: number,
  docs: number,
  observations: number,
): ReportValue {
  return {
    value: name,
    observations,
    docs,
    share,
    evidence: [],
    spelling: undefined,
  };
}

function verdict(spec: VerdictSpec = {}): CheckVerdict {
  const winner = spec.winner ?? "log in";
  const share = spec.share ?? 0.9;
  const docs = spec.docs ?? 10;
  const total = spec.total ?? 100;
  const observations = spec.observations ?? Math.round(share * total);
  const values: ReportValue[] = [
    value("other", 1 - share, 3, total - observations),
  ];
  if (spec.omitWinner !== true) {
    values.unshift(value(winner, share, docs, observations));
  }
  return {
    dimension: spec.dimension ?? "term.sign-in",
    scope: { kind: "repo", reason: "no-doc-type" },
    decision: {
      dimension: spec.dimension ?? "term.sign-in",
      status: spec.status ?? "convention",
      winner,
      totalObservations: total,
      docs: docs + 3,
      values,
      otherValues: 0,
      otherObservations: 0,
    },
  };
}

function direction(
  from: string,
  to: string,
  commits: number,
  swaps: number = commits,
): SwapDirection {
  return { from, to, swaps, commits, newestTime: 1_700_000_000 };
}

function swapsFor(
  groupId: string,
  directions: readonly SwapDirection[],
  commits?: number,
): GroupSwaps {
  return {
    groupId,
    directions,
    commits: commits ?? directions.reduce((sum, item) => sum + item.commits, 0),
    examples: [],
  };
}

function scoreOf(
  spec: VerdictSpec,
  overrides: Partial<ConfidenceContext> = {},
): number {
  return scoreVerdict(verdict(spec), context(overrides)).score;
}

function inputNames(spec: VerdictSpec, overrides: Partial<ConfidenceContext>) {
  return scoreVerdict(verdict(spec), context(overrides)).inputs.map(
    (input) => input.name,
  );
}

describe("scoreVerdict: each input on its own", () => {
  it("rises with the winner's share", () => {
    expect(scoreOf({ share: 0.95 })).toBeGreaterThan(scoreOf({ share: 0.85 }));
  });

  it("rises with the winner's docs", () => {
    expect(scoreOf({ docs: 30 })).toBeGreaterThan(scoreOf({ docs: 8 }));
  });

  it("rises when the weighted share is above the raw share and falls when below", () => {
    const ctx = { weights: only("recency"), recency: WEIGHTED };
    const equal = scoreOf({ share: 0.9, observations: 90 }, ctx);
    const newerFavoursWinner = scoreOf({ share: 0.9, observations: 85 }, ctx);
    const newerFavoursOthers = scoreOf({ share: 0.9, observations: 95 }, ctx);
    expect(newerFavoursWinner).toBeGreaterThan(equal);
    expect(newerFavoursOthers).toBeLessThan(equal);
  });

  it("rises with history towards the winner and falls with history away", () => {
    const none = scoreOf({ winner: "log in" }, { groupSwaps: [] });
    const towards = scoreOf(
      { winner: "log in" },
      { groupSwaps: [swapsFor("sign-in", [direction("login", "log in", 4)])] },
    );
    const away = scoreOf(
      { winner: "log in" },
      { groupSwaps: [swapsFor("sign-in", [direction("log in", "login", 4)])] },
    );
    expect(none).toBeGreaterThan(0);
    expect(towards).toBeGreaterThan(away);
    const baseline = scoreOf({ winner: "log in" });
    expect(towards).toBeGreaterThan(baseline);
    expect(away).toBeLessThan(baseline);
  });
});

describe("scoreVerdict: exact values", () => {
  it("gives 0 for a share at the threshold and 1 for a share of 1", () => {
    const ctx = { weights: only("share") };
    expect(scoreOf({ share: 0.8 }, ctx)).toBeCloseTo(0, 10);
    expect(scoreOf({ share: 1 }, ctx)).toBeCloseTo(1, 10);
    expect(scoreOf({ share: 0.9 }, ctx)).toBeCloseTo(0.5, 10);
  });

  it("gives 1 for any share when the threshold is 1", () => {
    expect(
      scoreOf({ share: 1 }, { weights: only("share"), threshold: 1 }),
    ).toBe(1);
  });

  it("gives 0 for docs at minDocs and 1 for 50 docs", () => {
    const ctx = { weights: only("docs") };
    expect(FULL_CONFIDENCE_DOCS).toBe(50);
    expect(scoreOf({ docs: 5 }, ctx)).toBeCloseTo(0, 10);
    expect(scoreOf({ docs: 50 }, ctx)).toBeCloseTo(1, 10);
    expect(scoreOf({ docs: 500 }, ctx)).toBe(1);
    const mid = Math.log(10 / 5) / Math.log(50 / 5);
    expect(scoreOf({ docs: 10 }, ctx)).toBeCloseTo(mid, 10);
  });

  it("gives 1 for docs when minDocs is at least 50", () => {
    expect(scoreOf({ docs: 60 }, { weights: only("docs"), minDocs: 50 })).toBe(
      1,
    );
    expect(scoreOf({ docs: 60 }, { weights: only("docs"), minDocs: 80 })).toBe(
      1,
    );
  });

  it("gives 1 for docs when minDocs is exactly 50 and the winner has 50", () => {
    expect(scoreOf({ docs: 50 }, { weights: only("docs"), minDocs: 50 })).toBe(
      1,
    );
  });

  it("gives 0.5 for recency when the shares are equal", () => {
    const ctx = { weights: only("recency"), recency: WEIGHTED };
    expect(scoreOf({ share: 0.9, observations: 90 }, ctx)).toBeCloseTo(0.5, 10);
  });

  it("gives 1 when newer docs favour the winner by 10 points", () => {
    expect(RECENCY_TREND_SCALE).toBe(5);
    const ctx = { weights: only("recency"), recency: WEIGHTED };
    expect(scoreOf({ share: 0.9, observations: 80 }, ctx)).toBeCloseTo(1, 10);
    expect(scoreOf({ share: 0.85, observations: 80 }, ctx)).toBeCloseTo(
      0.75,
      10,
    );
  });

  it("is the weighted mean of the inputs", () => {
    const result = scoreVerdict(
      verdict({ share: 0.9, docs: 10 }),
      context({ weights: { share: 3, docs: 1, recency: 0, history: 0 } }),
    );
    const docs = Math.log(2) / Math.log(10);
    expect(result.score).toBeCloseTo((3 * 0.5 + docs) / 4, 10);
    expect(result.inputs.map((input) => input.weight)).toEqual([3, 1]);
    expect(result.inputs[0]?.score).toBeCloseTo(0.5, 10);
    expect(result.inputs[1]?.score).toBeCloseTo(docs, 10);
  });
});

describe("scoreVerdict: inputs that are left out", () => {
  it("leaves recency out when the docs were weighted equally, and uses the other weights", () => {
    const result = scoreVerdict(
      verdict({ share: 0.9, docs: 10 }),
      context({ recency: EQUAL }),
    );
    expect(result.inputs.map((input) => input.name)).toEqual(["share", "docs"]);
    const docs = Math.log(2) / Math.log(10);
    expect(result.score).toBeCloseTo((0.4 * 0.5 + 0.2 * docs) / 0.6, 10);
  });

  it("lists present inputs in the order share, docs, recency, history with their weights", () => {
    const result = scoreVerdict(
      verdict(),
      context({
        recency: WEIGHTED,
        groupSwaps: [swapsFor("sign-in", [direction("login", "log in", 2)])],
      }),
    );
    expect(result.inputs.map((input) => input.name)).toEqual([
      "share",
      "docs",
      "recency",
      "history",
    ]);
    expect(result.inputs.map((input) => input.weight)).toEqual([
      0.4, 0.2, 0.2, 0.2,
    ]);
  });

  const towards = [swapsFor("sign-in", [direction("login", "log in", 3)])];

  it("has no history input without groupSwaps", () => {
    expect(inputNames({}, {})).not.toContain("history");
  });

  it("has no history input for a dimension that is not a word check", () => {
    expect(
      inputNames(
        { dimension: "heading.case.h1", winner: "sentence" },
        {
          groupSwaps: towards,
        },
      ),
    ).not.toContain("history");
  });

  it("matches a dimension to its group by name, not by splitting on dots", () => {
    const names = (dimension: string): string[] =>
      inputNames({ dimension }, { groupSwaps: towards });
    expect(names("term.sign-in")).toContain("history");
    expect(names("term.sign-in.before-noun")).toContain("history");
    expect(names("term.sign-in.elsewhere")).toContain("history");
    expect(names("term.sign-in.verb")).not.toContain("history");
    expect(names("term.sign.in")).not.toContain("history");
    expect(names("term.sign-in.other")).not.toContain("history");
  });

  it("has no history input when no entry has the group's id", () => {
    expect(
      inputNames(
        {},
        {
          groupSwaps: [
            swapsFor("other-group", [direction("login", "log in", 3)]),
          ],
        },
      ),
    ).not.toContain("history");
  });

  it("ignores a direction that names a word the group no longer has", () => {
    expect(
      inputNames(
        {},
        {
          groupSwaps: [swapsFor("sign-in", [direction("logon", "log in", 3)])],
        },
      ),
    ).not.toContain("history");
    expect(
      inputNames(
        {},
        {
          groupSwaps: [swapsFor("sign-in", [direction("log in", "logon", 3)])],
        },
      ),
    ).not.toContain("history");
  });

  it("ignores directions between two other variants", () => {
    expect(
      inputNames(
        {},
        {
          groupSwaps: [
            swapsFor("sign-in", [
              direction("login", "sign in", 5),
              direction("sign in", "login", 5),
            ]),
          ],
        },
      ),
    ).not.toContain("history");
  });

  it("counts a current direction next to a stale one", () => {
    const result = scoreVerdict(
      verdict(),
      context({
        weights: only("history"),
        groupSwaps: [
          swapsFor("sign-in", [
            direction("logon", "log in", 9),
            direction("login", "log in", 1),
          ]),
        ],
      }),
    );
    expect(result.score).toBeCloseTo(2 / 3, 10);
  });
});

describe("scoreVerdict: synonym history", () => {
  it("scores (towards + 1) / (towards + away + 2)", () => {
    const result = scoreVerdict(
      verdict(),
      context({
        weights: only("history"),
        groupSwaps: [
          swapsFor("sign-in", [
            direction("login", "log in", 3),
            direction("sign in", "log in", 1),
            direction("log in", "login", 2),
            direction("login", "sign in", 7),
          ]),
        ],
      }),
    );
    expect(result.score).toBeCloseTo(5 / 8, 10);
  });

  it("picks the fix with the most commits towards the winner", () => {
    const result = scoreVerdict(
      verdict(),
      context({
        groupSwaps: [
          swapsFor("sign-in", [
            direction("login", "log in", 2, 20),
            direction("sign in", "log in", 4, 4),
            direction("log in", "sign in", 30),
          ]),
        ],
      }),
    );
    expect(result.historyFix).toEqual({
      from: "sign in",
      to: "log in",
      commits: 4,
    });
  });

  it("breaks a tie on commits by swaps, then by from in code unit order", () => {
    const pick = (directions: SwapDirection[]) =>
      scoreVerdict(
        verdict(),
        context({ groupSwaps: [swapsFor("sign-in", directions)] }),
      ).historyFix?.from;
    expect(
      pick([
        direction("login", "log in", 3, 3),
        direction("sign in", "log in", 3, 5),
      ]),
    ).toBe("sign in");
    expect(
      pick([
        direction("sign in", "log in", 3, 4),
        direction("login", "log in", 3, 4),
      ]),
    ).toBe("login");
  });

  it("gives no fix when the only edit towards the winner has no commits", () => {
    const result = scoreVerdict(
      verdict(),
      context({
        groupSwaps: [
          swapsFor("sign-in", [
            direction("login", "log in", 0, 2),
            direction("log in", "login", 3),
          ]),
        ],
      }),
    );
    expect(result.inputs.map((input) => input.name)).toContain("history");
    expect(result.historyFix).toBeUndefined();
  });

  it("gives no fix when only edits away from the winner exist", () => {
    const result = scoreVerdict(
      verdict(),
      context({
        groupSwaps: [swapsFor("sign-in", [direction("log in", "login", 3)])],
      }),
    );
    expect(result.inputs.map((input) => input.name)).toContain("history");
    expect(result.historyFix).toBeUndefined();
    expect("historyFix" in result).toBe(false);
  });
});

describe("scoreVerdict: verb and noun history", () => {
  const dimension = "term.log-in.verb";
  const withCommits = (commits: number) =>
    scoreVerdict(
      verdict({ dimension, winner: "log in" }),
      context({
        weights: only("history"),
        groupSwaps: [
          swapsFor(
            "log-in",
            [direction("login", "log in", 1), direction("log in", "login", 1)],
            commits,
          ),
        ],
      }),
    );

  it("scores 0.5 + 0.5 * c / (c + 2) and only ever raises", () => {
    expect(withCommits(2).score).toBeCloseTo(0.75, 10);
    expect(withCommits(1).score).toBeCloseTo(0.5 + 0.5 / 3, 10);
    expect(withCommits(10).score).toBeGreaterThan(withCommits(1).score);
    expect(withCommits(1).score).toBeGreaterThan(0.5);
  });

  it("has nothing to say with 0 commits", () => {
    expect(withCommits(0).inputs.map((input) => input.name)).toEqual([
      "share",
      "docs",
    ]);
  });

  it("never gives a historyFix", () => {
    expect(withCommits(5).historyFix).toBeUndefined();
    expect(withCommits(5).inputs.map((input) => input.name)).toContain(
      "history",
    );
  });

  it("finds the group for the noun dimension too", () => {
    const result = scoreVerdict(
      verdict({ dimension: "term.log-in.noun", winner: "login" }),
      context({ groupSwaps: [swapsFor("log-in", [], 3)] }),
    );
    expect(result.inputs.map((input) => input.name)).toContain("history");
  });

  it("does not treat a synonym group's dimension as a verb-noun one", () => {
    const groups: VariantGroup[] = [VERB_NOUN];
    const result = scoreVerdict(
      verdict({ dimension: "term.log-in", winner: "login" }),
      context({ groups, groupSwaps: [swapsFor("log-in", [], 3)] }),
    );
    expect(result.inputs.map((input) => input.name)).not.toContain("history");
  });
});

describe("scoreVerdict: weights", () => {
  it("does not count an input with weight 0", () => {
    const a = scoreVerdict(
      verdict({ share: 0.9, docs: 10 }),
      context({ weights: { share: 1, docs: 0, recency: 0, history: 0 } }),
    );
    expect(a.score).toBeCloseTo(0.5, 10);
    expect(a.inputs.map((input) => input.name)).toEqual(["share", "docs"]);
  });

  it("falls back to the plain mean when every present weight is 0", () => {
    const result = scoreVerdict(
      verdict({ share: 0.9, docs: 10 }),
      context({
        weights: { share: 0, docs: 0, recency: 1, history: 1 },
        recency: EQUAL,
      }),
    );
    const docs = Math.log(2) / Math.log(10);
    expect(result.score).toBeCloseTo((0.5 + docs) / 2, 10);
  });
});

describe("levelFor", () => {
  const cutoffs = { strong: 0.75, hint: 0.3 };

  it("is strong at and above the strong cut-off", () => {
    expect(levelFor(0.75, cutoffs)).toBe("strong");
    expect(levelFor(0.7501, cutoffs)).toBe("strong");
    expect(levelFor(0.7499, cutoffs)).toBe("hint");
  });

  it("is hidden below the hint cut-off and a hint at it", () => {
    expect(levelFor(0.3, cutoffs)).toBe("hint");
    expect(levelFor(0.3001, cutoffs)).toBe("hint");
    expect(levelFor(0.2999, cutoffs)).toBe("hidden");
  });

  it("hides nothing with the default cut-offs", () => {
    expect(levelFor(0, DEFAULT_LEVEL_CUTOFFS)).toBe("hint");
    expect(levelFor(0.74, DEFAULT_LEVEL_CUTOFFS)).toBe("hint");
    expect(levelFor(0.75, DEFAULT_LEVEL_CUTOFFS)).toBe("strong");
  });

  it("is used by scoreVerdict with the given cut-offs", () => {
    const low = verdict({ share: 0.8, docs: 5 });
    const given = { cutoffs: { strong: 0.9, hint: 0.5 } };
    expect(scoreVerdict(low, context(given)).level).toBe("hidden");
    expect(scoreVerdict(low, context()).level).toBe("hint");
    expect(
      scoreVerdict(verdict({ share: 1, docs: 60 }), context(given)).level,
    ).toBe("strong");
  });
});

describe("scoreRewrite", () => {
  const match = (docs: number): NearMatch => ({
    hash: "h",
    text: "Open {CODE}.",
    uses: docs,
    docs,
    addedWords: 1,
    reordered: false,
    wordEdits: 1,
  });

  it("uses the docs input only", () => {
    const result = scoreRewrite(
      match(10),
      context({
        recency: WEIGHTED,
        groupSwaps: [swapsFor("sign-in", [direction("login", "log in", 3)])],
      }),
    );
    expect(result.inputs.map((input) => input.name)).toEqual(["docs"]);
    expect(result.score).toBeCloseTo(Math.log(2) / Math.log(10), 10);
    expect(result.historyFix).toBeUndefined();
    expect(result.level).toBe("hint");
  });

  it("rises with the docs, and gives 0 at minDocs and 1 at 50", () => {
    expect(scoreRewrite(match(5), context()).score).toBeCloseTo(0, 10);
    expect(scoreRewrite(match(50), context()).score).toBeCloseTo(1, 10);
    expect(scoreRewrite(match(20), context()).score).toBeGreaterThan(
      scoreRewrite(match(10), context()).score,
    );
  });

  it("falls back to the plain mean when the docs weight is 0", () => {
    const result = scoreRewrite(match(50), context({ weights: only("share") }));
    expect(result.score).toBeCloseTo(1, 10);
  });

  it("uses the given cut-offs", () => {
    const result = scoreRewrite(
      match(5),
      context({ cutoffs: { strong: 0.75, hint: 0.1 } }),
    );
    expect(result.level).toBe("hidden");
  });
});

describe("clamping and odd input", () => {
  const inRange = (value: number) => {
    expect(Number.isNaN(value)).toBe(false);
    expect(value).toBeGreaterThanOrEqual(0);
    expect(value).toBeLessThanOrEqual(1);
  };

  it("keeps every input within 0 to 1", () => {
    const result = scoreVerdict(
      verdict({ share: 1.2, docs: 1, observations: 1, total: 100 }),
      context({ recency: WEIGHTED }),
    );
    for (const input of result.inputs) {
      inRange(input.score);
    }
    inRange(result.score);
    const low = scoreVerdict(
      verdict({ share: 0.5, docs: 2 }),
      context({ recency: WEIGHTED }),
    );
    expect(low.inputs[0]?.score).toBe(0);
    expect(low.inputs[1]?.score).toBe(0);
  });

  it("clamps a share above 1", () => {
    const result = scoreVerdict(
      verdict({ share: 1.5 }),
      context({ weights: only("share") }),
    );
    expect(result.score).toBe(1);
  });

  it("clamps a big recency gap", () => {
    const high = scoreOf(
      { share: 0.95, observations: 10 },
      { weights: only("recency"), recency: WEIGHTED },
    );
    const low = scoreOf(
      { share: 0.8, observations: 99 },
      { weights: only("recency"), recency: WEIGHTED },
    );
    expect(high).toBe(1);
    expect(low).toBe(0);
  });

  it("gives no NaN when totalObservations is 0", () => {
    const result = scoreVerdict(
      verdict({ share: 0.9, total: 0, observations: 0 }),
      context({ recency: WEIGHTED }),
    );
    inRange(result.score);
    expect(result.inputs.find((i) => i.name === "recency")?.score).toBe(0.5);
  });

  it("handles a minDocs of 0 without NaN", () => {
    inRange(scoreOf({ docs: 10 }, { minDocs: 0 }));
    inRange(scoreOf({ docs: 0 }, { minDocs: 0 }));
  });
});

describe("scoreVerdict: not a convention", () => {
  it("throws for a verdict that is not a convention", () => {
    const message = "Only a convention can be scored.";
    expect(() =>
      scoreVerdict(verdict({ status: "no-clear-convention" }), context()),
    ).toThrow(new Error(message));
    expect(() =>
      scoreVerdict(verdict({ status: "too-few-docs" }), context()),
    ).toThrow(new Error(message));
  });

  it("throws for a convention that has no winner", () => {
    const base = verdict();
    const noWinner: CheckVerdict = {
      ...base,
      decision: { ...base.decision, winner: undefined },
    };
    expect(() => scoreVerdict(noWinner, context())).toThrow(
      new Error("Only a convention can be scored."),
    );
  });

  it("throws when the winner is missing from the values", () => {
    expect(() =>
      scoreVerdict(verdict({ omitWinner: true }), context()),
    ).toThrow(new Error("The winner is missing from the values."));
  });
});
