import { stripVTControlCharacters } from "node:util";
import type {
  HouseStyleReport,
  ReportDimension,
  ReportValue,
  TeamTerm,
} from "@tulis/pena";
import { describe, expect, it } from "vitest";
import { PLAIN_STYLE, styleFor } from "../style.js";
import { renderReportText } from "./report-text.js";

const ESC = String.fromCodePoint(0x1b);
const BIDI = String.fromCodePoint(0x202e);
const NOW = new Date("2026-12-22T12:00:00Z");
const COLOUR = styleFor({ write: () => true, isTTY: true }, {});

function value(
  name: string,
  docs: number,
  share = 1,
  spelling?: string,
): ReportValue {
  return {
    value: name,
    observations: docs,
    docs,
    share,
    evidence: [],
    spelling,
  };
}

function dimension(
  name: string,
  status: ReportDimension["status"],
  values: readonly ReportValue[],
  extra: { readonly teamChoice?: string; readonly docs?: number } = {},
): ReportDimension {
  return {
    dimension: name,
    status,
    winner: status === "convention" ? values[0]?.value : undefined,
    totalObservations: 1,
    docs: extra.docs ?? values[0]?.docs ?? 0,
    values,
    otherValues: 0,
    otherObservations: 0,
    ...(extra.teamChoice === undefined ? {} : { teamChoice: extra.teamChoice }),
  };
}

/** A convention for a term, one value used in the given docs. */
function term(group: string, docs: number, share = 1): ReportDimension {
  return dimension(`term.${group}`, "convention", [value(group, docs, share)]);
}

function split(group: string, docs: number): ReportDimension {
  return dimension(`term.${group}`, "no-clear-convention", [
    value("a b", docs, 0.56),
    value("a-b", 1, 0.44),
    value("ab", 1, 0),
  ]);
}

function report(
  dimensions: readonly ReportDimension[],
  extra: {
    readonly conventions?: number;
    readonly docs?: number;
    readonly teamTerms?: readonly TeamTerm[];
    readonly tooFew?: boolean;
    readonly branch?: string;
  } = {},
): HouseStyleReport {
  const docs = extra.docs ?? 3158;
  return {
    prod: {
      branch: extra.branch ?? "main",
      ref: "refs/remotes/origin/main",
      commit: "dbf97d4aabbccddeeff00112233445566778899a",
      committedAt: "2026-11-26T10:00:00Z",
    },
    settings: {
      threshold: 0.8,
      minDocs: 5,
      docTypeMinDocs: 5,
      frontmatterKey: undefined,
    },
    recency: { kind: "weighted", halfLifeDays: 730, complete: true },
    totals: {
      listedDocs: docs,
      analysedDocs: docs,
      skipped: 0,
      nonEnglish: 0,
      tooLarge: 0,
      missing: 0,
      untypedDocs: 0,
    },
    tooFewDocs: extra.tooFew === true ? { found: docs, needed: 5 } : undefined,
    conventionCount:
      extra.conventions ??
      dimensions.filter((each) => each.status === "convention").length,
    teamTerms: extra.teamTerms ?? [],
    repo: { docs, dimensions, commonSections: [] },
    docTypes: [],
    evidenceUnavailableDocs: 0,
  };
}

function render(given: HouseStyleReport): string {
  return renderReportText(given, { now: NOW, style: PLAIN_STYLE });
}

/** The group titles and rows: no heading line, counts or footer. */
function body(given: HouseStyleReport): string[] {
  return render(given)
    .split("\n")
    .slice(3, -3)
    .filter((line) => !line.endsWith("Docs"));
}

const FOOTER =
  "Everything, with examples and doc types: tulis report --format markdown";

function teamTerm(
  name: string,
  settled: boolean,
  places: readonly (readonly [number, number])[],
): TeamTerm {
  return {
    groupId: name,
    term: name,
    settled,
    places: places.map(([termDocs, docs]) => ({
      dimension: `term.${name}`,
      termDocs,
      docs,
    })),
  };
}

describe("renderReportText", () => {
  const full = report(
    [
      dimension("admonition.syntax", "convention", [
        value("github-alert", 1297, 0.99, "> [!note]"),
      ]),
      dimension("code.fence", "convention", [value("backticks", 1755)]),
      dimension("heading.case.h1", "convention", [
        value("sentence", 2355, 0.9),
      ]),
      dimension("heading.end-punct", "convention", [
        value("none", 3112, 0.999),
      ]),
      term("sidebar", 767, 0.99),
      split("rerun", 57),
    ],
    {
      teamTerms: [teamTerm("project", false, [[15, 20]])],
    },
  );

  it("prints the title, the counts, the groups and the footer", () => {
    expect(render(full)).toBe(
      [
        "House style on main, 26 days ago (dbf97d4)",
        "5 conventions from 3,158 docs. 1 more check has no clear style.",
        "",
        "                                       House style               Share    Docs",
        "  Headings",
        "    Heading end punctuation            No punctuation             >99%   3,112",
        "    Page title case                    Sentence case               90%   2,355",
        "  Notes and warnings",
        "    Note syntax                        GitHub alert (> [!note])    99%   1,297",
        "  Code blocks",
        "    Code fence style                   Backticks (```)            100%   1,755",
        "  Wording",
        "    Sidebar                            sidebar                     99%     767",
        "  No clear style",
        "    Rerun                              a b 56%, a-b 44%",
        "  Chosen by your team",
        "    project                            15 of 20 docs",
        "",
        FOOTER,
        "",
      ].join("\n"),
    );
  });

  it("paints titles, styles and the command, and reads the same without", () => {
    const painted = renderReportText(full, { now: NOW, style: COLOUR });
    expect(stripVTControlCharacters(painted)).toBe(render(full));
    expect(painted).toContain(COLOUR.bold("House style on main"));
    expect(painted).toContain(COLOUR.dim(" (dbf97d4)"));
    expect(painted).toContain(COLOUR.dim("House style"));
    expect(painted).toContain(COLOUR.bold("Wording"));
    expect(painted).toContain(COLOUR.bold("No clear style"));
    expect(painted).toContain(COLOUR.bold("Chosen by your team"));
    expect(painted).toContain(COLOUR.accent("Sentence case"));
    expect(painted).toContain(COLOUR.accent("project"));
    expect(painted).toContain(COLOUR.accent("tulis report --format markdown"));
  });

  it("lists wording last, titled Wording", () => {
    const lines = body(
      report([
        dimension("phrasing.purpose-clause", "convention", [value("start", 9)]),
        term("sidebar", 900),
        dimension("shape.intro", "convention", [value("yes", 8)]),
      ]),
    );
    expect(lines.filter((line) => /^ {2}\S/.test(line))).toEqual([
      "  Phrasing",
      "  Page shape",
      "  Wording",
    ]);
  });

  it("shows 5 rows with no more line, and says how many more past 5", () => {
    const terms = (count: number): ReportDimension[] =>
      Array.from({ length: count }, (_, i) => term(`w${String(i)}`, 100 - i));
    expect(body(report(terms(5)))).toHaveLength(6);
    expect(render(report(terms(5)))).not.toContain("more");
    expect(body(report(terms(6))).at(-1)).toBe("    + 1 more");
    expect(body(report(terms(1009))).at(-1)).toBe("    + 1,004 more");
  });

  it("puts the most used first and keeps the report's order on a tie", () => {
    const names = body(
      report([term("aa", 1), term("bb", 7), term("cc", 7), term("dd", 9)]),
    )
      .slice(1)
      .map((line) => line.trim().split(" ")[0]);
    expect(names).toEqual(["Dd", "Bb", "Cc", "Aa"]);
  });

  it("counts and orders by the docs that follow the style, not all docs", () => {
    const rows = body(
      report([
        dimension("term.aa", "convention", [value("aa", 5, 0.9)], { docs: 90 }),
        dimension("term.bb", "convention", [value("bb", 7, 0.9)], { docs: 8 }),
      ]),
    );
    expect(rows.slice(1).map((row) => row.trim().split(/ {2,}/))).toEqual([
      ["Bb", "bb", "90%", "7"],
      ["Aa", "aa", "90%", "5"],
    ]);
  });

  it("orders the split checks by the docs of their first value", () => {
    const rows = body(
      report([
        split("aa", 1),
        dimension("term.bb", "no-clear-convention", [value("x", 5, 0.5)], {
          docs: 2,
        }),
        dimension("term.cc", "no-clear-convention", [value("y", 3, 0.5)], {
          docs: 100,
        }),
        split("dd", 5),
        split("ee", 1),
        split("ff", 1),
      ]),
    );
    expect(rows.map((line) => line.trim().split(" ")[0])).toEqual([
      "No",
      "Bb",
      "Dd",
      "Cc",
      "Aa",
      "Ee",
      "+",
    ]);
    expect(rows.at(-1)).toBe("    + 1 more");
  });

  it("never rounds a share up to the threshold or to 100", () => {
    const shares = body(
      report([term("a", 3, 0.799), term("b", 2, 0.999), term("c", 1, 0.001)]),
    ).map((line) => / (\S+%) /.exec(line)?.[1]);
    expect(shares.slice(1)).toEqual(["79%", ">99%", "<1%"]);
    const undecided = dimension("term.d", "no-clear-convention", [
      value("d", 3, 0.799),
    ]);
    expect(body(report([undecided])).join("\n")).toMatch(/ d 79%$/);
  });

  it("words the counts in the singular and leaves out a zero", () => {
    const line = (given: HouseStyleReport): string | undefined =>
      render(given).split("\n")[1];
    expect(line(report([term("a", 1)], { docs: 1 }))).toBe(
      "1 convention from 1 doc.",
    );
    expect(line(report([split("a", 1), split("b", 1)]))).toBe(
      "0 conventions from 3,158 docs. 2 more checks have no clear style.",
    );
    expect(
      line(
        report([
          dimension("term.a", "no-clear-convention", [], { teamChoice: "x" }),
        ]),
      ),
    ).toBe("0 conventions from 3,158 docs.");
  });

  it("leaves out checks with a chosen term, and checks with too few docs", () => {
    const text = render(
      report([
        dimension("term.chosen", "convention", [value("x", 9)], {
          teamChoice: "x",
        }),
        dimension("term.few", "too-few-docs", [value("y", 1)]),
      ]),
    );
    expect(text).not.toContain("Chosen");
    expect(text).not.toContain("Few");
    expect(text).not.toContain("Wording");
  });

  it("prints two lines when there is nothing to list", () => {
    expect(render(report([], { docs: 7 }))).toBe(
      "House style on main, 26 days ago (dbf97d4)\n0 conventions from 7 docs.\n",
    );
  });

  it("says when there are too few docs", () => {
    expect(render(report([], { docs: 3, tooFew: true }))).toBe(
      "House style on main, 26 days ago (dbf97d4)\n0 conventions from 3 docs.\nToo few docs to learn from: found 3, need 5.\n",
    );
  });

  it("has no heading line when only splits are listed", () => {
    expect(render(report([split("rerun", 3)])).split("\n")).toEqual([
      "House style on main, 26 days ago (dbf97d4)",
      "0 conventions from 3,158 docs. 1 more check has no clear style.",
      "",
      "  No clear style",
      "    Rerun                              a b 56%, a-b 44%",
      "",
      FOOTER,
      "",
    ]);
  });

  it("words a chosen term in each state", () => {
    const rows = body(
      report([], {
        teamTerms: [
          teamTerm("done", true, [[3, 3]]),
          teamTerm("partly", false, [
            [0, 0],
            [1, 1],
          ]),
          teamTerm("unused", false, [[0, 0]]),
          teamTerm("many", false, [[15, 20]]),
        ],
      }),
    );
    expect(rows.map((row) => row.trim().split(/ {2,}/))).toEqual([
      ["Chosen by your team"],
      ["done", "followed"],
      ["partly", "1 of 1 doc"],
      ["unused", "not used yet"],
      ["many", "15 of 20 docs"],
    ]);
  });

  it("lists 5 chosen terms in the report's order, then how many more", () => {
    const terms = Array.from({ length: 6 }, (_, i) =>
      teamTerm(`t${String(6 - i)}`, true, []),
    );
    const rows = body(report([], { teamTerms: terms }));
    expect(rows.map((row) => row.trim().split(" ")[0])).toEqual([
      "Chosen",
      "t6",
      "t5",
      "t4",
      "t3",
      "t2",
      "+",
    ]);
  });

  it("lines up names and styles across every group", () => {
    const long = "a-name-that-is-longer-than-the-usual-width-of-names";
    const lines = render(
      report([term("a", 2), split(long, 1)], {
        teamTerms: [teamTerm("t", true, [])],
      }),
    )
      .split("\n")
      .slice(3);
    const column = (line: string | undefined, text: string): number =>
      line?.indexOf(text) ?? -1;
    const at = column(lines[2], " a ") + 1;
    expect(at).toBeGreaterThan(50);
    expect(column(lines[0], "House style")).toBe(at);
    expect(column(lines[4], "a b 56%")).toBe(at);
    expect(column(lines[6], "followed")).toBe(at);
  });

  it("counts the width of a name in code points", () => {
    const name = String.fromCodePoint(0x1f600).repeat(34);
    const rows = body(
      report([], {
        teamTerms: [teamTerm(name, true, []), teamTerm("t", true, [])],
      }),
    );
    expect(rows[1]).toBe(`    ${name}  followed`);
  });

  it("never lets text from the repo reach the terminal raw", () => {
    const hostile = `x${ESC}[31m${BIDI}y`;
    const given = report(
      [
        dimension(`term.${hostile}`, "convention", [value(hostile, 4)]),
        dimension(`code.lang-name.${hostile}`, "convention", [
          value(hostile, 3),
        ]),
        dimension("admonition.syntax", "convention", [
          value("directive", 2, 1, hostile),
        ]),
        dimension("term.split", "no-clear-convention", [value(hostile, 2)]),
      ],
      { branch: hostile, teamTerms: [teamTerm(hostile, true, [])] },
    );
    // A doc type name comes from frontmatter; the summary shows none.
    const typed: HouseStyleReport = {
      ...given,
      docTypes: [
        {
          type: hostile,
          docs: 1,
          assignedBy: { frontmatter: 1, folder: 0, rules: [] },
          ownCounts: false,
          differences: [],
          commonSections: [],
        },
      ],
    };
    const painted = renderReportText(typed, { now: NOW, style: COLOUR });
    const stripped = [1, 2, 22, 36, 39].reduce(
      (rest, code) => rest.replaceAll(`${ESC}[${String(code)}m`, ""),
      painted,
    );
    expect(stripped).not.toContain(ESC);
    expect(stripped).not.toContain(BIDI);
    expect(stripped).toBe(render(given));
    expect(stripped).toContain("x?[31m?y");
  });

  it("makes the commit safe", () => {
    const given = report([]);
    const text = render({
      ...given,
      prod: { ...given.prod, commit: `a${ESC}${BIDI}bcdefgh` },
    });
    expect(text.split("\n")[0]).toBe(
      "House style on main, 26 days ago (a??bcde)",
    );
  });
});
