import type { CheckVerdict, PageRange } from "@tulis/pena";
import { describe, expect, it } from "vitest";
import { renderCheckGithub } from "./check-github.js";
import type { CheckReport, PageResult, ReportedFlag } from "./check-result.js";

const LIMIT =
  " GitHub may show only the first 10 of each kind on the pull request.";

function flag(
  level: "strong" | "hint",
  line: number,
  extra: { readonly dimension?: string; readonly endLine?: number } = {},
): ReportedFlag {
  const dimension = extra.dimension ?? "term.sign-in";
  const verdict: CheckVerdict = {
    dimension,
    scope: { kind: "repo", reason: "no-doc-type" },
    decision: {
      dimension,
      winner: "log in",
      values: [
        {
          value: "log in",
          observations: 34,
          docs: 34,
          share: 1,
          evidence: [],
          spelling: undefined,
        },
      ],
      docs: 34,
      otherValues: 0,
      status: "convention",
      totalObservations: 34,
      otherObservations: 0,
    },
  };
  const range: PageRange = {
    start: { line, column: 9 },
    end: { line: extra.endLine ?? line, column: 14 },
  };
  return {
    kind: "check",
    flag: {
      observation: {
        dimension,
        value: "login",
        line,
        text: "You login first.",
        range: { start: 0, end: 5 },
      },
      winner: "log in",
      verdict,
      confidence: { score: 0.5, level, inputs: [] },
    },
    range,
    evidence: [],
  };
}

function page(file: string, flags: readonly ReportedFlag[]): PageResult {
  return {
    file,
    warnings: [],
    result: {
      kind: "checked",
      linesChecked: { kind: "changed" },
      docType: undefined,
      flags,
      noClearConvention: [],
    },
  };
}

function render(pages: readonly PageResult[], inActions = false): string[] {
  const report: CheckReport = {
    run: {
      scopeOption: "changed",
      prodBranch: "main",
      prodRef: "refs/heads/main",
      prodCommit: "0".repeat(40),
      notes: [],
    },
    pages,
    failOn: "none",
    failed: false,
  };
  return renderCheckGithub(report, { inActions }).split("\n");
}

const MESSAGE = 'House style: "log in" (34 of 34 docs)';

describe("renderCheckGithub", () => {
  it("gives every strong flag of all pages, then every hint", () => {
    const lines = render([
      page("a.md", [flag("hint", 1), flag("strong", 2), flag("strong", 3)]),
      page("b.md", [flag("hint", 4), flag("strong", 5)]),
    ]);
    const note = (kind: string, file: string, line: number): string =>
      `::${kind} file=${file},line=${String(line)},col=9,endLine=${String(line)},endColumn=14,title=Tulis%3A Wording%3A Sign in (term.sign-in)::${MESSAGE}`;
    expect(lines).toEqual([
      note("warning", "a.md", 2),
      note("warning", "a.md", 3),
      note("warning", "b.md", 5),
      note("notice", "a.md", 1),
      note("notice", "b.md", 4),
      "2 pages: 2 checked, 5 flags (3 strong, 2 hints)",
      "",
    ]);
  });

  it("leaves out the columns of a flag over several lines", () => {
    expect(render([page("a.md", [flag("hint", 4, { endLine: 6 })])])[0]).toBe(
      `::notice file=a.md,line=4,endLine=6,title=Tulis%3A Wording%3A Sign in (term.sign-in)::${MESSAGE}`,
    );
  });

  it("warns about GitHub's limit past 10 of either kind", () => {
    const many = (level: "strong" | "hint", count: number): ReportedFlag[] =>
      Array.from({ length: count }, (_, i) => flag(level, i + 1));
    const last = (flags: readonly ReportedFlag[]): string =>
      render([page("a.md", flags)]).at(-2) ?? "";
    expect(last([...many("strong", 10), ...many("hint", 10)])).not.toContain(
      LIMIT,
    );
    expect(last(many("strong", 11))).toContain(LIMIT);
    expect(last(many("hint", 11))).toContain(LIMIT);
  });

  it("escapes the file and, in Actions, breaks commands in title and message", () => {
    const hostile = flag("strong", 1, { dimension: "term.##[x]%,:" });
    const pages = [page("##[g]/a:b,c%d.md", [hostile])];
    const start =
      "::warning file=##[g]/a%3Ab%2Cc%25d.md,line=1,col=9,endLine=1,endColumn=14,title=Tulis%3A Wording%3A ";
    const title = (marker: string): string =>
      `${marker}%25%2C%3A (term.${marker}%25%2C%3A)`;
    expect(render(pages, true)[0]).toBe(
      `${start}${title("## [x]")}::${MESSAGE}`,
    );
    expect(render(pages, false)[0]).toBe(
      `${start}${title("##[x]")}::${MESSAGE}`,
    );
  });

  it("keeps a file name with line breaks on one line, and its own %0A", () => {
    const lines = render([page("a\r\n::error::b%0A.md", [flag("strong", 1)])]);
    expect(lines[0]).toContain(
      "::warning file=a%0D%0A%3A%3Aerror%3A%3Ab%250A.md,line=1,",
    );
    expect(lines).toHaveLength(3);
  });
});
