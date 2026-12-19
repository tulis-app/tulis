import { describe, expect, it } from "vitest";
import type { ConfidenceWeights } from "../config/config-types.js";
import type { ReportValue } from "../report/report-model.js";
import type { NearMatch } from "../templates/template-types.js";
import { TEMPLATE_REWRITE_CHECK } from "../templates/template-types.js";
import type { CheckVerdict } from "./check-model.js";
import {
  scoreRewrite,
  scoreVerdict,
  type ConfidenceContext,
} from "./confidence.js";
import {
  DISMISSALS_TO_HIDE,
  DISMISSAL_SCORE_FACTOR,
  type DismissalTotals,
} from "./confidence-model.js";

const SHARE_ONLY: ConfidenceWeights = {
  share: 1,
  docs: 0,
  recency: 0,
  history: 0,
};
const DOCS_ONLY: ConfidenceWeights = {
  share: 0,
  docs: 1,
  recency: 0,
  history: 0,
};

function context(
  weights: ConfidenceWeights,
  dismissals?: DismissalTotals,
): ConfidenceContext {
  return {
    weights,
    threshold: 0.8,
    minDocs: 5,
    recency: { kind: "equal", reason: "no-history" },
    groups: [],
    ...(dismissals === undefined ? {} : { dismissals }),
  };
}

function reportValue(name: string, share: number, docs: number): ReportValue {
  return {
    value: name,
    observations: Math.round(share * 100),
    docs,
    share,
    evidence: [],
    spelling: undefined,
  };
}

/** A convention whose share input alone gives (share - 0.8) / 0.2. */
function verdict(share: number, dimension = "term.sign-in"): CheckVerdict {
  return {
    dimension,
    scope: { kind: "repo", reason: "no-doc-type" },
    decision: {
      dimension,
      status: "convention",
      winner: "log in",
      totalObservations: 100,
      docs: 20,
      values: [reportValue("log in", share, 20), reportValue("login", 0.05, 3)],
      otherValues: 0,
      otherObservations: 0,
    },
  };
}

function totals(entries: Record<string, number>): DismissalTotals {
  return new Map(Object.entries(entries));
}

// A share of 1 gives a score of 1; 0.952 gives 0.76, just above "strong".
const STRONG = verdict(1);
const JUST_STRONG = verdict(0.952);

describe("scoreVerdict with team dismissals", () => {
  it("gives today's result, with no dismissals field, for none", () => {
    const plain = scoreVerdict(STRONG, context(SHARE_ONLY));
    const empty = scoreVerdict(STRONG, context(SHARE_ONLY, totals({})));
    const zero = scoreVerdict(
      STRONG,
      context(SHARE_ONLY, totals({ "term.sign-in": 0 })),
    );
    expect(plain.score).toBe(1);
    expect(plain.level).toBe("strong");
    expect(empty).toEqual(plain);
    expect(zero).toEqual(plain);
    expect("dismissals" in plain).toBe(false);
    expect("dismissals" in empty).toBe(false);
    expect("dismissals" in zero).toBe(false);
  });

  it("multiplies the score by the factor once for one dismissal", () => {
    const base = scoreVerdict(JUST_STRONG, context(SHARE_ONLY));
    const result = scoreVerdict(
      JUST_STRONG,
      context(SHARE_ONLY, totals({ "term.sign-in": 1 })),
    );
    expect(result.score).toBeCloseTo(base.score * DISMISSAL_SCORE_FACTOR, 12);
    expect(result.dismissals).toBe(1);
  });

  it("turns a flag just above strong into a hint after one dismissal", () => {
    const before = scoreVerdict(JUST_STRONG, context(SHARE_ONLY));
    expect(before.score).toBeGreaterThan(0.75);
    expect(before.level).toBe("strong");
    const after = scoreVerdict(
      JUST_STRONG,
      context(SHARE_ONLY, totals({ "term.sign-in": 1 })),
    );
    expect(after.score).toBeLessThan(0.75);
    expect(after.level).toBe("hint");
  });

  it("keeps the flag visible as a hint up to one below the hide count", () => {
    const count = DISMISSALS_TO_HIDE - 1;
    const result = scoreVerdict(
      STRONG,
      context(SHARE_ONLY, totals({ "term.sign-in": count })),
    );
    expect(result.level).toBe("hint");
    expect(result.dismissals).toBe(count);
    expect(result.score).toBeCloseTo(DISMISSAL_SCORE_FACTOR ** count, 12);
  });

  it("hides the flag at the hide count and far above it", () => {
    for (const count of [DISMISSALS_TO_HIDE, 1_000_000, 500_000_000]) {
      const result = scoreVerdict(
        STRONG,
        context(SHARE_ONLY, totals({ "term.sign-in": count })),
      );
      expect(result.level).toBe("hidden");
      expect(result.dismissals).toBe(count);
      expect(result.score).toBeGreaterThanOrEqual(0);
      expect(result.score).toBeLessThanOrEqual(1);
    }
  });

  it("hides at the hide count even when the hint cut-off is 0 and the score is high", () => {
    const result = scoreVerdict(STRONG, {
      ...context(SHARE_ONLY, totals({ "term.sign-in": DISMISSALS_TO_HIDE })),
      cutoffs: { strong: 0.5, hint: 0 },
    });
    expect(result.score).toBeGreaterThan(0.5);
    expect(result.level).toBe("hidden");
  });

  it("uses the lowered score with the given cut-offs below the hide count", () => {
    const result = scoreVerdict(STRONG, {
      ...context(SHARE_ONLY, totals({ "term.sign-in": 2 })),
      cutoffs: { strong: 0.9, hint: 0.85 },
    });
    // 0.9 ** 2 = 0.81, under the hint cut-off.
    expect(result.level).toBe("hidden");
  });

  it("changes nothing for a different check ID", () => {
    const plain = scoreVerdict(STRONG, context(SHARE_ONLY));
    const other = scoreVerdict(
      STRONG,
      context(
        SHARE_ONLY,
        totals({ "term.sign-in.noun": 9, "term.log-in": 9, "heading.x": 9 }),
      ),
    );
    expect(other).toEqual(plain);
  });

  it("matches the check ID of the verdict's dimension exactly", () => {
    const noun = verdict(1, "term.log-in.noun");
    const result = scoreVerdict(
      noun,
      context(SHARE_ONLY, totals({ "term.log-in.verb": 7 })),
    );
    expect(result.level).toBe("strong");
    expect("dismissals" in result).toBe(false);
  });

  it("never changes the inputs", () => {
    const plain = scoreVerdict(JUST_STRONG, context(SHARE_ONLY));
    for (const count of [1, 4, 5, 1_000_000]) {
      const result = scoreVerdict(
        JUST_STRONG,
        context(SHARE_ONLY, totals({ "term.sign-in": count })),
      );
      expect(result.inputs).toEqual(plain.inputs);
    }
  });

  it("keeps the history fix next to the dismissals", () => {
    const result = scoreVerdict(
      STRONG,
      context(SHARE_ONLY, totals({ "term.sign-in": 2 })),
    );
    expect(result.historyFix).toBeUndefined();
    expect(result.dismissals).toBe(2);
  });

  it("is not broken by check IDs named like object members", () => {
    // Built from pairs: `{ __proto__: 9 }` would set the prototype, not a key.
    const hostile: DismissalTotals = new Map([
      ["__proto__", 9],
      ["constructor", 9],
      ["toString", 9],
      ["hasOwnProperty", 9],
    ]);
    const plain = scoreVerdict(STRONG, context(SHARE_ONLY));
    expect(scoreVerdict(STRONG, context(SHARE_ONLY, hostile))).toEqual(plain);
    const named = verdict(1, "__proto__");
    const hidden = scoreVerdict(named, context(SHARE_ONLY, hostile));
    expect(hidden.level).toBe("hidden");
    expect(hidden.dismissals).toBe(9);
  });

  it("counts a total that is not 1 or more as none", () => {
    const plain = scoreVerdict(STRONG, context(SHARE_ONLY));
    for (const bad of [0, -3, 0.5, Number.NaN]) {
      const result = scoreVerdict(
        STRONG,
        context(SHARE_ONLY, totals({ "term.sign-in": bad })),
      );
      expect(result).toEqual(plain);
    }
  });
});

describe("scoreRewrite with team dismissals", () => {
  const match: NearMatch = {
    hash: "h",
    text: "Open {CODE}.",
    uses: 50,
    docs: 50,
    addedWords: 1,
    reordered: false,
    wordEdits: 1,
  };

  it("uses the template.rewrite check ID", () => {
    expect(TEMPLATE_REWRITE_CHECK).toBe("template.rewrite");
  });

  it("gives today's result for none", () => {
    const plain = scoreRewrite(match, context(DOCS_ONLY));
    expect(plain.score).toBeCloseTo(1, 12);
    expect(plain.level).toBe("strong");
    expect("dismissals" in plain).toBe(false);
  });

  it("lowers the score and counts the dismissals", () => {
    const plain = scoreRewrite(match, context(DOCS_ONLY));
    const result = scoreRewrite(
      match,
      context(DOCS_ONLY, totals({ [TEMPLATE_REWRITE_CHECK]: 1 })),
    );
    expect(result.score).toBeCloseTo(plain.score * DISMISSAL_SCORE_FACTOR, 12);
    // 0.9 is still above the strong cut-off of 0.75.
    expect(result.level).toBe("strong");
    expect(result.dismissals).toBe(1);
    expect(result.inputs).toEqual(plain.inputs);
  });

  it("stays visible at 4 and is hidden at 5 and 1,000,000", () => {
    const at = (count: number) =>
      scoreRewrite(
        match,
        context(DOCS_ONLY, totals({ [TEMPLATE_REWRITE_CHECK]: count })),
      );
    expect(at(DISMISSALS_TO_HIDE - 1).level).toBe("hint");
    expect(at(DISMISSALS_TO_HIDE).level).toBe("hidden");
    expect(at(1_000_000).level).toBe("hidden");
  });

  it("is not changed by dismissals of a word check", () => {
    const plain = scoreRewrite(match, context(DOCS_ONLY));
    const other = scoreRewrite(
      match,
      context(DOCS_ONLY, totals({ "term.sign-in": 9 })),
    );
    expect(other).toEqual(plain);
  });
});
