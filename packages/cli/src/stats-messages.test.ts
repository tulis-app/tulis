import type { CheckStats, LocalStats } from "@tulis/pena";
import { describe, expect, it } from "vitest";
import { statsReportLines } from "./stats-messages.js";

const NONE: CheckStats = { strong: 0, hint: 0, fixed: 0, dismissed: 0 };

const EMPTY: LocalStats = {
  firstDay: "2026-12-22",
  lastDay: "2026-12-22",
  daysUsed: 1,
  checkRuns: 0,
  pagesChecked: 0,
  pagesWithoutFlags: 0,
  fixPreviews: 0,
  fixesSaved: 0,
  pairsAccepted: 0,
  pairsRejected: 0,
  lastIndex: undefined,
  checks: new Map(),
  teamGroups: NONE,
};

function report(change: Partial<LocalStats>): string[] {
  return statsReportLines({ ...EMPTY, ...change }, "0.1.0");
}

/** The names in the table, top to bottom, without the total. */
function tableNames(lines: readonly string[]): string[] {
  const [start, end] = lines.flatMap((line, at) =>
    line.startsWith("  ---") ? [at] : [],
  );
  return lines
    .slice((start ?? 0) + 1, end)
    .map((line) => line.trim().split(/\s{2,}/)[0] ?? "");
}

describe("statsReportLines", () => {
  it("lays out a full report", () => {
    const lines = report({
      lastDay: "2027-01-14",
      daysUsed: 9,
      checkRuns: 31,
      pagesChecked: 48,
      pagesWithoutFlags: 20,
      fixPreviews: 12,
      fixesSaved: 7,
      pairsAccepted: 5,
      pairsRejected: 3,
      lastIndex: { elapsedMs: 6213, docs: 1240 },
      checks: new Map([
        ["heading.case.h2plus", { ...NONE, hint: 8, dismissed: 2 }],
        ["term.sign-in", { strong: 10, hint: 4, fixed: 9, dismissed: 0 }],
      ]),
      teamGroups: { strong: 4, hint: 2, fixed: 4, dismissed: 1 },
    });
    expect(lines).toEqual([
      "Tulis stats for this repo",
      "",
      "  Used                 9 days, from 22 Dec 2026 to 14 Jan 2027",
      "  Pages checked        48, in 31 runs of tulis check",
      "  Pages with no flags  20",
      "  Fixes                12 previewed, 7 saved",
      "  Suggested pairs      5 accepted, 3 rejected",
      "  Last full index      6.2 s for 1,240 docs",
      "  Tulis version        0.1.0",
      "",
      "Flags by check",
      "",
      "  Check                 Strong  Hint  Fixed  Dismissed",
      "  ----------------------------------------------------",
      "  Wording: Sign in          10     4      9          0",
      "  Lower heading case         0     8      0          2",
      "  Your own word groups       4     2      4          1",
      "  ----------------------------------------------------",
      "  Total                     14    14     13          3",
      "",
      "  Strong, Hint  Flags tulis check showed. A flag counts each time it is shown.",
      "  Fixed         Flags fixed with tulis fix --write. Edits you make by hand don't count.",
      "  Dismissed     Times you used tulis dismiss.",
      "",
      "These are counts only: no text from your docs, no file names, and no words from your team's list.",
      "They stay on this computer unless you share them.",
    ]);
  });

  it("says one day, one run and one doc", () => {
    const lines = report({
      checkRuns: 1,
      lastIndex: { elapsedMs: 40, docs: 1 },
    });
    expect(lines).toContain("  Used                 1 day, 22 Dec 2026");
    expect(lines).toContain(
      "  Pages checked        0, in 1 run of tulis check",
    );
    expect(lines).toContain("  Last full index      0.0 s for 1 doc");
  });

  it("says when there is no index and no flag yet", () => {
    const lines = report({});
    expect(lines).toContain("  Last full index      not run yet");
    const at = lines.indexOf("Flags by check");
    expect(lines.slice(at, at + 5)).toEqual([
      "Flags by check",
      "",
      "  None yet.",
      "",
      "These are counts only: no text from your docs, no file names, and no words from your team's list.",
    ]);
    expect(lines.join("\n")).not.toContain("Dismissed");
  });

  it("orders rows by flags shown, then fixed, dismissed and name", () => {
    const lines = report({
      checks: new Map([
        ["ui.format", { ...NONE, strong: 1 }],
        ["shape.intro", { ...NONE, hint: 1 }],
        ["code.fence", { ...NONE, strong: 1, dismissed: 1 }],
        ["code.lang-tag", { ...NONE, hint: 1, fixed: 1 }],
        ["procedure.intro", { ...NONE, strong: 1, hint: 1 }],
      ]),
      teamGroups: { ...NONE, strong: 99 },
    });
    expect(tableNames(lines)).toEqual([
      "Procedure introduction",
      "Language tag on code blocks",
      "Code fence style",
      "Intro paragraph after the title",
      "UI label format",
      "Your own word groups",
    ]);
  });

  it("puts the check dismissed more often first, before the name", () => {
    const lines = report({
      checks: new Map([
        ["code.fence", { ...NONE, dismissed: 1 }],
        ["ui.format", { ...NONE, dismissed: 2 }],
      ]),
    });
    expect(tableNames(lines)).toEqual(["UI label format", "Code fence style"]);
  });

  it("leaves out a check whose counts are all zero", () => {
    const lines = report({ checks: new Map([["ui.format", NONE]]) });
    expect(lines).toContain("  None yet.");
  });

  it("leaves out the team row when it has no count", () => {
    const lines = report({
      checks: new Map([["ui.format", { ...NONE, fixed: 1 }]]),
    });
    expect(tableNames(lines)).toEqual(["UI label format"]);
  });

  it("widens a number column for a large count", () => {
    const lines = report({ teamGroups: { ...NONE, strong: 12_345_678 } });
    expect(lines).toContain(
      "  Check                     Strong  Hint  Fixed  Dismissed",
    );
    expect(lines).toContain(
      "  Your own word groups  12,345,678     0      0          0",
    );
  });

  /** The table's lines: the heading, the rows and the total. */
  function tableLinesOf(lines: readonly string[]): readonly string[] {
    const start = lines.findIndex((line) => line.startsWith("  Check "));
    return lines.slice(start, lines.indexOf("", start));
  }

  const longName = `term.${"long-word-".repeat(8)}end`;
  const many = { strong: 1234, hint: 0, fixed: 1_000_000, dismissed: 7 };

  it.each<[string, Partial<LocalStats>]>([
    [
      "a very long name and large counts",
      {
        checks: new Map([
          [longName, many],
          ["ui.format", { ...NONE, hint: 12_345 }],
        ]),
        teamGroups: { ...NONE, strong: 999 },
      },
    ],
    [
      "a total wider than every row",
      {
        checks: new Map([["ui.format", { ...NONE, strong: 999_999 }]]),
        teamGroups: { ...NONE, strong: 999_999 },
      },
    ],
    ["one row", { checks: new Map([["ui.format", { ...NONE, hint: 1 }]]) }],
    ["only the team's row", { teamGroups: many }],
  ])(
    "keeps the columns lined up and the total right for %s",
    (_name, change) => {
      const [header, divider, ...rest] = tableLinesOf(report(change));
      const total = rest.at(-1) ?? "";
      const rows = rest.slice(0, -2);
      const ends = ["Strong", "Hint", "Fixed", "Dismissed"].map(
        (heading) => (header ?? "").indexOf(heading) + heading.length,
      );
      /** The number that ends under each heading, with nothing after the last. */
      const numbers = (line: string): number[] => {
        expect(line).toHaveLength(ends[3] ?? 0);
        return ends.map((end) => {
          expect(line.charAt(end - 1)).toMatch(/\d/);
          expect(line.slice(end, end + 2)).toMatch(/^ *$/);
          const text = / {2}([\d,]+)$/.exec(line.slice(0, end))?.[1] ?? "";
          return Number(text.replaceAll(",", ""));
        });
      };

      expect(divider).toBe(`  ${"-".repeat((ends[3] ?? 0) - 2)}`);
      expect(rest.at(-2)).toBe(divider);
      expect(rows.length).toBe(
        (change.checks?.size ?? 0) + (change.teamGroups === undefined ? 0 : 1),
      );
      const sums = rows
        .map(numbers)
        .reduce((a, b) => a.map((n, column) => n + (b[column] ?? 0)));
      expect(numbers(total)).toEqual(sums);
    },
  );
});
