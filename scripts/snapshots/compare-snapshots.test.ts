import { describe, expect, it } from "vitest";
import { compareSnapshots, MAX_DIFFERENCE_LINES } from "./compare-snapshots.ts";
import type { CorpusSnapshot, PageCheck } from "./snapshot-types.ts";

function flag(checkId: string): Record<string, unknown> {
  return { checkId, file: "docs/a.md" };
}

function page(file: string, flags: string[] = [], exitCode = 0): PageCheck {
  return { file, exitCode, result: { pages: [{ flags: flags.map(flag) }] } };
}

function dimension(
  name: string,
  fields: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    dimension: name,
    status: "convention",
    winner: "sentence",
    totalObservations: 10,
    docs: 5,
    ...fields,
  };
}

function makeSnapshot(
  report: Record<string, unknown> = {},
  checks: readonly PageCheck[] = [page("docs/a.md")],
  commit = "a".repeat(40),
): CorpusSnapshot {
  return {
    formatVersion: 1,
    corpus: "medplum",
    commit,
    report: {
      totals: { analysedDocs: 1727, skippedDocs: 2 },
      conventionCount: 4,
      repo: {
        dimensions: [
          dimension("heading.case.h2plus"),
          dimension("list.marker"),
        ],
        commonSections: [{ name: "intro", docs: 3, share: 0.5 }],
      },
      docTypes: [
        { type: "api", differences: [dimension("heading.case.h2plus")] },
      ],
      ...report,
    },
    checks,
  };
}

function lines(
  before: CorpusSnapshot,
  after: CorpusSnapshot,
): readonly string[] {
  return compareSnapshots(before, after).lines;
}

describe("compareSnapshots", () => {
  it("calls identical snapshots the same", () => {
    expect(compareSnapshots(makeSnapshot(), makeSnapshot())).toEqual({
      corpus: "medplum",
      same: true,
      count: 0,
      lines: [],
    });
  });

  it("says when there is no approved snapshot", () => {
    const result = compareSnapshots(undefined, makeSnapshot());
    expect(result.same).toBe(false);
    expect(result.lines).toEqual(["medplum: no approved snapshot yet."]);
  });

  it("reports a commit change first, with 7 characters of each", () => {
    const after = makeSnapshot({}, [page("docs/a.md")], "b".repeat(40));
    expect(lines(makeSnapshot(), after)).toEqual([
      "medplum: the corpus commit changed (aaaaaaa to bbbbbbb), so every count may change.",
    ]);
  });

  it("reports totals and the convention count with separators", () => {
    const after = makeSnapshot({
      totals: { analysedDocs: 1726, skippedDocs: 2 },
      conventionCount: 5,
    });
    expect(lines(makeSnapshot(), after)).toEqual([
      "report: analysed docs 1,727 to 1,726",
      "report: convention count 4 to 5",
    ]);
  });

  it("reports a status change", () => {
    const after = makeSnapshot({
      repo: {
        dimensions: [
          dimension("heading.case.h2plus", { status: "no-clear-convention" }),
          dimension("list.marker"),
        ],
        commonSections: [{ name: "intro", docs: 3, share: 0.5 }],
      },
    });
    expect(lines(makeSnapshot(), after)).toEqual([
      "heading.case.h2plus: convention to no clear convention",
    ]);
  });

  it("reports a winner change, and hides fingerprints", () => {
    const repoWith = (winner: string): Record<string, unknown> => ({
      repo: {
        dimensions: [dimension("list.marker", { winner })],
        commonSections: [],
      },
    });
    const base = makeSnapshot(repoWith("dash"));
    expect(lines(base, makeSnapshot(repoWith("star")))).toEqual([
      "list.marker: winner changed from dash to star",
    ]);
    expect(lines(base, makeSnapshot(repoWith("#0123456789ab")))).toEqual([
      "list.marker: winner changed",
    ]);
  });

  it("reports changed observations and docs", () => {
    const after = makeSnapshot({
      repo: {
        dimensions: [
          dimension("heading.case.h2plus", {
            totalObservations: 1200,
            docs: 6,
          }),
          dimension("list.marker"),
        ],
        commonSections: [{ name: "intro", docs: 3, share: 0.5 }],
      },
    });
    expect(lines(makeSnapshot(), after)).toEqual([
      "heading.case.h2plus: observations 10 to 1,200",
      "heading.case.h2plus: docs 5 to 6",
    ]);
  });

  it("reports added and removed dimensions", () => {
    const after = makeSnapshot({
      repo: {
        dimensions: [dimension("heading.case.h2plus"), dimension("new.one")],
        commonSections: [{ name: "intro", docs: 3, share: 0.5 }],
      },
    });
    expect(lines(makeSnapshot(), after)).toEqual([
      "report: dimensions 1 added, 1 removed.",
    ]);
  });

  it("reports doc type changes by type and dimension", () => {
    const after = makeSnapshot({
      docTypes: [
        {
          type: "api",
          differences: [dimension("heading.case.h2plus", { docs: 9 })],
        },
      ],
    });
    expect(lines(makeSnapshot(), after)).toEqual([
      "heading.case.h2plus (api docs): docs 5 to 9",
    ]);
  });

  it("counts common sections whose docs changed", () => {
    const after = makeSnapshot({
      repo: {
        dimensions: [
          dimension("heading.case.h2plus"),
          dimension("list.marker"),
        ],
        commonSections: [{ name: "intro", docs: 4, share: 0.6 }],
      },
    });
    expect(lines(makeSnapshot(), after)).toEqual([
      "report: 1 common section changed.",
    ]);
  });

  it("falls back to other details for a change nothing else explains", () => {
    const after = makeSnapshot({ prodBranch: "trunk" });
    expect(lines(makeSnapshot(), after)).toEqual([
      "report: other details changed.",
    ]);
  });

  it("adds the fallback line next to specific lines", () => {
    const after = makeSnapshot({ conventionCount: 5, prodBranch: "trunk" });
    expect(lines(makeSnapshot(), after)).toEqual([
      "report: convention count 4 to 5",
      "report: other details changed.",
    ]);
  });

  it("reports pages added to and dropped from the sample", () => {
    const before = makeSnapshot({}, [page("a.md"), page("b.md")]);
    const after = makeSnapshot({}, [page("b.md"), page("c.md"), page("d.md")]);
    expect(lines(before, after)).toEqual([
      "checks: 2 pages added to the sample.",
      "checks: 1 page dropped from the sample.",
    ]);
  });

  it("reports flag totals per check ID", () => {
    const before = makeSnapshot({}, [
      page("a.md", ["procedure.step-start", "x.y"]),
    ]);
    const after = makeSnapshot({}, [
      page("a.md", ["procedure.step-start", "procedure.step-start", "x.y"]),
      page("b.md", ["z.z"]),
    ]);
    expect(lines(before, after)).toEqual([
      "checks: 1 page added to the sample.",
      "procedure.step-start: 1 to 2 flags",
      "z.z: 0 to 1 flags",
      "checks: 1 page has a different result.",
    ]);
  });

  it("counts the flags of every page in one result", () => {
    const both: PageCheck = {
      file: "a.md",
      exitCode: 0,
      result: { pages: [{ flags: [flag("x.y")] }, { flags: [flag("x.y")] }] },
    };
    const before = makeSnapshot({}, [page("a.md", ["x.y"])]);
    expect(lines(before, makeSnapshot({}, [both]))).toEqual([
      "x.y: 1 to 2 flags",
      "checks: 1 page has a different result.",
    ]);
  });

  it("reports changed exit codes", () => {
    const before = makeSnapshot({}, [page("a.md", [], 0)]);
    const after = makeSnapshot({}, [page("a.md", [], 1)]);
    expect(lines(before, after)).toEqual([
      "checks: 1 page has a different exit code.",
    ]);
  });

  it("reports pages whose result differs without a flag change", () => {
    const before = makeSnapshot({}, [page("a.md", ["x.y"])]);
    const moved: PageCheck = {
      file: "a.md",
      exitCode: 0,
      result: { pages: [{ flags: [flag("x.y")], checked: 2 }] },
    };
    expect(lines(before, makeSnapshot({}, [moved]))).toEqual([
      "checks: 1 page has a different result.",
    ]);
  });

  it("never prints values or file names", () => {
    const before = makeSnapshot({}, [page("docs/secret-name.md", ["x.y"])]);
    const after = makeSnapshot({}, [page("docs/other-name.md", ["x.y"])]);
    const text = lines(before, after).join("\n");
    expect(text).not.toContain("secret-name");
    expect(text).not.toContain("other-name");
  });

  it("orders commit, report, then checks", () => {
    const after = makeSnapshot(
      { conventionCount: 9 },
      [page("docs/a.md", ["x.y"])],
      "c".repeat(40),
    );
    const result = lines(makeSnapshot(), after);
    expect(result[0]).toContain("commit changed");
    expect(result[1]).toContain("convention count");
    expect(result[2]).toContain("x.y: 0 to 1 flags");
  });

  it("keeps 14 lines and counts the rest", () => {
    const ids = Array.from({ length: 20 }, (_, i) => `c.${String(i + 10)}`);
    const after = makeSnapshot({}, [page("docs/a.md", ids)]);
    const result = compareSnapshots(makeSnapshot(), after);
    expect(result.lines).toHaveLength(MAX_DIFFERENCE_LINES);
    expect(result.lines.at(-1)).toBe("...and 7 more differences.");
    expect(result.count).toBe(21);
  });

  it("does not cap exactly 15 lines", () => {
    const ids = Array.from({ length: 14 }, (_, i) => `c.${String(i + 10)}`);
    const after = makeSnapshot({}, [page("docs/a.md", ids)]);
    const result = compareSnapshots(makeSnapshot(), after);
    expect(result.lines).toHaveLength(15);
    expect(result.lines.at(-1)).toContain("different result");
  });

  it("does not throw on malformed shapes", () => {
    const weird: unknown[] = [
      null,
      "text",
      7,
      [],
      { totals: "x", repo: 5, docTypes: {}, conventionCount: "y" },
      {
        totals: { a: {} },
        repo: { dimensions: [1, null, { dimension: 3 }], commonSections: "x" },
        docTypes: [{ type: "t", differences: 4 }, 9],
      },
    ];
    for (const report of weird) {
      for (const checks of [[], [page("a.md")]]) {
        const a = { ...makeSnapshot(), report };
        const b = { ...makeSnapshot(), report: weird[5], checks };
        const result = compareSnapshots(a, b);
        expect(result.lines.length).toBeLessThanOrEqual(MAX_DIFFERENCE_LINES);
      }
    }
    const badChecks = { ...makeSnapshot(), checks: "no" as never };
    expect(lines(makeSnapshot(), badChecks)).toEqual([
      "checks: other details changed.",
    ]);
  });
});
