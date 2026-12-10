import { describe, expect, it } from "vitest";
import type { Label, LabelFile, LabelledFlag } from "./precision-types.ts";
import { renderScore, scoreLabels } from "./score.ts";

let counter = 0;

function flag(
  corpus: string,
  checkId: string,
  name: string,
  label?: Label,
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
