import { describe, expect, it } from "vitest";
import type { Label, LabelFile, LabelledFlag } from "./precision-types.ts";
import {
  cutoffTable,
  renderCutoffs,
  renderScore,
  scoreLabels,
} from "./score.ts";

let counter = 0;

function flag(
  corpus: string,
  checkId: string,
  name: string,
  label?: Label,
  extra: Partial<LabelledFlag> = {},
): LabelledFlag {
  counter++;
  return {
    key: counter.toString(16).padStart(16, "0"),
    corpus,
    file: "a.md",
    line: 1,
    link: "https://github.com/o/r/blob/abc/a.md?plain=1#L1",
    name,
    checkId,
    lineText: "text",
    found: "a",
    expected: "b",
    counts: [],
    examples: [],
    ...(label === undefined ? {} : { label }),
    ...extra,
  };
}

function many(
  count: number,
  corpus: string,
  checkId: string,
  name: string,
  label?: Label,
): LabelledFlag[] {
  return Array.from({ length: count }, () =>
    flag(corpus, checkId, name, label),
  );
}

function fileOf(
  corpora: readonly string[],
  flags: readonly LabelledFlag[],
  retired: readonly LabelledFlag[] = [],
): LabelFile {
  return {
    version: 1,
    made: "2026-12-10",
    corpora: corpora.map((name) => ({
      name,
      commit: "a".repeat(40),
      docs: 1,
      flagsFound: 1,
    })),
    flags,
    retired,
  };
}

describe("scoreLabels", () => {
  it("counts right, wrong, unsure and unlabelled", () => {
    const score = scoreLabels(
      fileOf(
        ["c"],
        [
          ...many(7, "c", "x.y", "X", "right"),
          ...many(3, "c", "x.y", "X", "wrong"),
          ...many(2, "c", "x.y", "X", "unsure"),
          ...many(4, "c", "x.y", "X"),
        ],
      ),
    );
    expect(score.overall.right).toBe(7);
    expect(score.overall.wrong).toBe(3);
    expect(score.overall.unsure).toBe(2);
    expect(score.overall.unlabelled).toBe(4);
  });

  it("works out the Wilson interval for 7 right and 3 wrong", () => {
    const { overall } = scoreLabels(
      fileOf(
        ["c"],
        [
          ...many(7, "c", "x.y", "X", "right"),
          ...many(3, "c", "x.y", "X", "wrong"),
        ],
      ),
    );
    expect(overall.precision).toBeCloseTo(0.7, 4);
    expect(overall.low).toBeCloseTo(0.3968, 4);
    expect(overall.high).toBeCloseTo(0.8922, 4);
  });

  it("keeps the interval inside 0 and 1 at the extremes", () => {
    const all = scoreLabels(
      fileOf(["c"], many(5, "c", "x.y", "X", "right")),
    ).overall;
    expect(all.precision).toBe(1);
    expect(all.high).toBeLessThanOrEqual(1);
    expect(all.low).toBeCloseTo(0.5655, 4);
    const none = scoreLabels(
      fileOf(["c"], many(5, "c", "x.y", "X", "wrong")),
    ).overall;
    expect(none.precision).toBe(0);
    expect(none.low).toBeGreaterThanOrEqual(0);
    expect(none.high).toBeCloseTo(0.4345, 4);
  });

  it("gives no precision when nothing is right or wrong", () => {
    const { overall } = scoreLabels(
      fileOf(
        ["c"],
        [...many(2, "c", "x.y", "X", "unsure"), ...many(1, "c", "x.y", "X")],
      ),
    );
    expect(overall).toEqual({ right: 0, wrong: 0, unsure: 2, unlabelled: 1 });
    expect(overall).not.toHaveProperty("precision");
  });

  it("never counts retired flags", () => {
    const score = scoreLabels(
      fileOf(
        ["c"],
        many(1, "c", "x.y", "X", "right"),
        many(5, "c", "x.y", "X", "wrong"),
      ),
    );
    expect(score.overall.right).toBe(1);
    expect(score.overall.wrong).toBe(0);
  });

  it("lists corpora in file order, with a line of zeros for an empty one", () => {
    const score = scoreLabels(
      fileOf(
        ["zeta", "alpha", "empty"],
        [
          ...many(1, "alpha", "x.y", "X", "right"),
          ...many(2, "zeta", "x.y", "X", "wrong"),
        ],
      ),
    );
    expect(score.byCorpus.map((entry) => entry.corpus)).toEqual([
      "zeta",
      "alpha",
      "empty",
    ]);
    expect(score.byCorpus[0]).toMatchObject({
      right: 0,
      wrong: 2,
      precision: 0,
    });
    expect(score.byCorpus[2]).toEqual({
      corpus: "empty",
      right: 0,
      wrong: 0,
      unsure: 0,
      unlabelled: 0,
    });
  });

  it("sorts checks by right plus wrong, most first, then by check ID", () => {
    const score = scoreLabels(
      fileOf(
        ["c"],
        [
          ...many(1, "c", "b.check", "B", "right"),
          ...many(1, "c", "a.check", "A", "wrong"),
          ...many(3, "c", "z.check", "Z", "right"),
          ...many(9, "c", "q.check", "Q"),
        ],
      ),
    );
    expect(score.byCheck.map((entry) => entry.checkId)).toEqual([
      "z.check",
      "a.check",
      "b.check",
      "q.check",
    ]);
    expect(score.byCheck[0]?.name).toBe("Z");
  });
});

describe("renderScore", () => {
  it("renders a small file as a whole", () => {
    const flags = [
      ...many(
        70,
        "kubernetes-website",
        "heading.case.h2plus",
        "Heading case",
        "right",
      ),
      ...many(
        25,
        "kubernetes-website",
        "heading.case.h2plus",
        "Heading case",
        "wrong",
      ),
      ...many(
        5,
        "kubernetes-website",
        "heading.case.h2plus",
        "Heading case",
        "unsure",
      ),
      ...many(100, "gitlab", "term.use", "Preferred term"),
    ];
    const text = renderScore(
      scoreLabels(fileOf(["kubernetes-website", "gitlab"], flags)),
    );
    expect(text).toBe(
      [
        "Precision on 95 labelled flags: 74%, likely between 64% and 81%.",
        "Right 70, wrong 25, not sure 5, not labelled yet 100.",
        "",
        "By level",
        "  No score   74%  (70 right, 25 wrong, 5 not sure, 100 not labelled)",
        "",
        "By corpus",
        "  kubernetes-website   74%  (70 right, 25 wrong, 5 not sure, 0 not labelled)",
        "  gitlab               no labels yet  (0 right, 0 wrong, 0 not sure, 100 not labelled)",
        "",
        "By check",
        "  Heading case (heading.case.h2plus)   74%  (70 right, 25 wrong, 5 not sure, 0 not labelled)",
        "  Preferred term (term.use)            no labels yet  (0 right, 0 wrong, 0 not sure, 100 not labelled)",
        "",
      ].join("\n"),
    );
  });

  it("says no flags are labelled yet when right plus wrong is 0", () => {
    const text = renderScore(
      scoreLabels(
        fileOf(
          ["c"],
          [...many(2, "c", "x.y", "X", "unsure"), ...many(3, "c", "x.y", "X")],
        ),
      ),
    );
    expect(text.split("\n").slice(0, 2)).toEqual([
      "No flags are labelled right or wrong yet, so there is no precision number.",
      "Right 0, wrong 0, not sure 2, not labelled yet 3.",
    ]);
  });

  it("uses the singular for one labelled flag", () => {
    const text = renderScore(
      scoreLabels(fileOf(["c"], many(1, "c", "x.y", "X", "right"))),
    );
    expect(
      text.startsWith("Precision on 1 labelled flag: 100%, likely between "),
    ).toBe(true);
  });

  it("ends with exactly one newline", () => {
    const text = renderScore(scoreLabels(fileOf([], [])));
    expect(text.endsWith("\n")).toBe(true);
    expect(text.endsWith("\n\n")).toBe(false);
  });
});

function scored(
  confidence: number | undefined,
  level: "strong" | "hint" | undefined,
  label?: Label,
): LabelledFlag {
  return flag("c", "x.y", "X", label, {
    ...(confidence === undefined ? {} : { confidence }),
    ...(level === undefined ? {} : { level }),
  });
}

describe("scoreLabels by level", () => {
  const file = fileOf(
    ["c"],
    [
      scored(0.9, "strong", "right"),
      scored(0.8, "strong", "right"),
      scored(0.7, "strong", "wrong"),
      scored(0.5, "hint", "wrong"),
      scored(0.4, "hint", "unsure"),
      scored(0.3, "hint"),
      scored(undefined, undefined, "right"),
    ],
  );

  it("groups flags as strong, hint, then no level", () => {
    const { byLevel } = scoreLabels(file);
    expect(byLevel.map((entry) => entry.level)).toEqual([
      "strong",
      "hint",
      "none",
    ]);
    expect(byLevel[0]).toMatchObject({
      right: 2,
      wrong: 1,
      unsure: 0,
      unlabelled: 0,
    });
    expect(byLevel[1]).toMatchObject({
      right: 0,
      wrong: 1,
      unsure: 1,
      unlabelled: 1,
    });
    expect(byLevel[2]).toMatchObject({ right: 1, wrong: 0 });
    expect(byLevel[0]?.precision).toBeCloseTo(2 / 3);
    expect(byLevel[1]?.precision).toBe(0);
  });

  it("leaves out a group with no flags", () => {
    const { byLevel } = scoreLabels(
      fileOf(["c"], [scored(0.9, "strong", "right")]),
    );
    expect(byLevel.map((entry) => entry.level)).toEqual(["strong"]);
  });

  it("has no groups when there are no flags", () => {
    expect(scoreLabels(fileOf(["c"], [])).byLevel).toEqual([]);
  });

  it("does not count retired flags", () => {
    const { byLevel } = scoreLabels(
      fileOf(["c"], [], [scored(0.9, "strong", "right")]),
    );
    expect(byLevel).toEqual([]);
  });
});

describe("renderScore by level", () => {
  it("puts the section between the headline and By corpus", () => {
    const text = renderScore(
      scoreLabels(
        fileOf(
          ["c"],
          [
            scored(0.9, "strong", "right"),
            scored(0.5, "hint", "wrong"),
            scored(undefined, undefined, "right"),
          ],
        ),
      ),
    );
    const lines = text.split("\n");
    const level = lines.indexOf("By level");
    expect(level).toBe(3);
    expect(lines[1]).toMatch(/^Right 2, wrong 1/);
    expect(lines[level + 1]).toBe(
      "  Strong     100%  (1 right, 0 wrong, 0 not sure, 0 not labelled)",
    );
    expect(lines[level + 2]).toBe(
      "  Hint       0%  (0 right, 1 wrong, 0 not sure, 0 not labelled)",
    );
    expect(lines[level + 3]).toBe(
      "  No score   100%  (1 right, 0 wrong, 0 not sure, 0 not labelled)",
    );
    expect(level).toBeLessThan(lines.indexOf("By corpus"));
  });

  it("leaves the section out when there are no flags", () => {
    expect(renderScore(scoreLabels(fileOf(["c"], [])))).not.toContain(
      "By level",
    );
  });
});

describe("cutoffTable", () => {
  it("has a row for 0, 5, ... 95", () => {
    const rows = cutoffTable(fileOf(["c"], []));
    expect(rows.map((row) => row.cutoff)).toEqual(
      Array.from({ length: 20 }, (_unused, index) => index * 5),
    );
  });

  it("shows a flag at exactly 0.6 at 60 and hides it at 65", () => {
    const rows = cutoffTable(
      fileOf(
        ["c"],
        [scored(0.6, "hint", "right"), scored(0.9, "strong", "wrong")],
      ),
    );
    const at = (cutoff: number) => rows.find((row) => row.cutoff === cutoff);
    expect(at(60)?.shown).toMatchObject({ right: 1, wrong: 1 });
    expect(at(60)?.hidden).toMatchObject({ right: 0, wrong: 0 });
    expect(at(65)?.shown).toMatchObject({ right: 0, wrong: 1 });
    expect(at(65)?.hidden).toMatchObject({ right: 1, wrong: 0 });
    expect(at(0)?.shown).toMatchObject({ right: 1, wrong: 1 });
    expect(at(95)?.shown).toMatchObject({ right: 0, wrong: 0 });
  });

  it("puts a score just under a cut-off on the hidden side", () => {
    // Guard: no multiple of 5 hundredths multiplies out under itself in
    // floating point, so the whole-hundredth rounding cannot change this.
    const rows = cutoffTable(fileOf(["c"], [scored(0.29, "hint", "right")]));
    expect(rows.find((row) => row.cutoff === 30)?.shown.right).toBe(0);
    expect(rows.find((row) => row.cutoff === 25)?.shown.right).toBe(1);
  });

  it("leaves out a flag with no confidence", () => {
    const rows = cutoffTable(
      fileOf(["c"], [scored(undefined, undefined, "right")]),
    );
    for (const row of rows) {
      expect(row.shown).toMatchObject({ right: 0, wrong: 0, unlabelled: 0 });
      expect(row.hidden).toMatchObject({ right: 0, wrong: 0, unlabelled: 0 });
    }
  });

  it("counts unsure and unlabelled flags without scoring them", () => {
    const rows = cutoffTable(
      fileOf(
        ["c"],
        [
          scored(0.8, "strong", "right"),
          scored(0.8, "strong", "unsure"),
          scored(0.8, "strong"),
          scored(0.1, "hint", "wrong"),
        ],
      ),
    );
    const row = rows.find((entry) => entry.cutoff === 50);
    expect(row?.shown).toMatchObject({
      right: 1,
      unsure: 1,
      unlabelled: 1,
      precision: 1,
    });
    expect(row?.hidden).toMatchObject({ wrong: 1, precision: 0 });
  });
});

describe("renderCutoffs", () => {
  it("writes a title and one plain line per cut-off", () => {
    const flags = [
      ...Array.from({ length: 3 }, () => scored(0.7, "strong", "right")),
      scored(0.7, "strong", "wrong"),
      scored(0.7, "strong"),
      scored(0.2, "hint", "right"),
      scored(0.2, "hint", "wrong"),
    ];
    const text = renderCutoffs(cutoffTable(fileOf(["c"], flags)));
    const lines = text.split("\n");
    expect(text.endsWith("\n")).toBe(true);
    expect(text.endsWith("\n\n")).toBe(false);
    expect(lines[0]).toBe("If flags under a score were hidden");
    expect(lines).toHaveLength(22);
    expect(lines[1]).toBe(
      "  under 0.00 hidden: 7 shown, 67% right (4 right, 2 wrong); 0 hidden (0 right, 0 wrong)",
    );
    expect(lines.at(-2)).toBe(
      "  under 0.95 hidden: 0 shown, no labels (0 right, 0 wrong); 7 hidden (4 right, 2 wrong)",
    );
    expect(text).toContain(
      "  under 0.60 hidden: 5 shown, 75% right (3 right, 1 wrong); 2 hidden (1 right, 1 wrong)",
    );
  });
});
