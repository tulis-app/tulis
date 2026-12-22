import { describe, expect, it } from "vitest";
import {
  REPORT_ONLY_SENTENCES,
  renderReportMarkdown,
} from "./render-markdown.js";
import { REPORT_ONLY_CHECKS } from "./report-model.js";
import type {
  CommonSection,
  HouseStyleReport,
  ReportDimension,
  ReportDocType,
  ReportValue,
  TeamTerm,
} from "./report-model.js";

function value(
  name: string,
  observations: number,
  docs: number,
  share: number,
  evidence: ReportValue["evidence"] = [],
  spelling?: string,
): ReportValue {
  return { value: name, observations, docs, share, evidence, spelling };
}

function dimension(
  name: string,
  status: ReportDimension["status"],
  winner: string | undefined,
  totalObservations: number,
  values: readonly ReportValue[],
): ReportDimension {
  return {
    dimension: name,
    status,
    winner,
    totalObservations,
    docs: 10,
    values,
    otherValues: 0,
    otherObservations: 0,
  };
}

function docType(
  overrides: Partial<ReportDocType> & { type: string },
): ReportDocType {
  return {
    docs: 10,
    assignedBy: { frontmatter: 0, folder: 0, rules: [] },
    ownCounts: true,
    differences: [],
    commonSections: [],
    ...overrides,
  };
}

function section(
  name: string,
  docs: number,
  share: number,
  displayName = name.charAt(0).toUpperCase() + name.slice(1),
): CommonSection {
  return { name, displayName, docs, share };
}

const NOW = new Date("2026-11-29T14:03:11+01:00");

function baseReport(
  overrides: Partial<HouseStyleReport> = {},
): HouseStyleReport {
  return {
    prod: {
      branch: "main",
      ref: "refs/remotes/origin/main",
      commit: "0123456789abcdef0123456789abcdef01234567",
      committedAt: "2026-11-26T14:03:11+01:00",
    },
    settings: {
      threshold: 0.8,
      minDocs: 5,
      docTypeMinDocs: 5,
      frontmatterKey: undefined,
    },
    recency: { kind: "weighted", halfLifeDays: 730, complete: true },
    totals: {
      listedDocs: 0,
      analysedDocs: 0,
      skipped: 0,
      nonEnglish: 0,
      tooLarge: 0,
      missing: 0,
      untypedDocs: 0,
    },
    tooFewDocs: undefined,
    conventionCount: 0,
    teamTerms: [],
    repo: { docs: 0, dimensions: [], commonSections: [] },
    docTypes: [],
    evidenceUnavailableDocs: 0,
    ...overrides,
  };
}

function fullReport(): HouseStyleReport {
  const shellEvidence = [{ file: "docs/my guide/a (1).md", line: 7 }];
  const repoDimensions: ReportDimension[] = [
    dimension("zzz.custom", "convention", "odd|value", 10, [
      value("odd|value", 10, 4, 1),
    ]),
    dimension("term.sign-in", "convention", "sign in", 40, [
      value("sign in", 38, 20, 0.95, [
        { file: "docs/a.md", line: 3 },
        { file: "docs/b.md", line: 9 },
      ]),
      value("log in", 2, 2, 0.05),
    ]),
    dimension("term.sign-in.verb", "no-clear-convention", undefined, 20, [
      value("sign in", 11, 6, 0.55, [{ file: "docs/c.md", line: 1 }]),
      value("log in", 9, 5, 0.45, [{ file: "docs/d.md", line: 2 }]),
      value("login", 0, 0, 0),
    ]),
    dimension("phrasing.purpose-clause", "too-few-docs", undefined, 3, [
      value("start", 2, 2, 0.6667),
      value("end", 1, 1, 0.3333),
    ]),
    dimension("heading.case.h1", "convention", "sentence", 1200, [
      value("sentence", 1130, 1100, 0.9417, [{ file: "docs/h.md", line: 1 }]),
      value("title", 70, 60, 0.0583),
    ]),
    dimension("heading.case.h2plus", "no-clear-convention", undefined, 1000, [
      value("sentence", 796, 700, 0.796),
      value("title", 204, 200, 0.204),
    ]),
    dimension("procedure.numbering", "convention", "sequential", 300, [
      value("sequential", 299, 100, 0.9967),
      value("all-ones", 1, 1, 0.004),
    ]),
    dimension("admonition.syntax", "convention", "github-alert", 50, [
      value("github-alert", 50, 25, 1, [], "> [!note]"),
    ]),
    dimension("code.lang-name.shell", "convention", "bash", 100, [
      value("bash", 90, 40, 0.9),
    ]),
    dimension("code.lang-name.text", "convention", "none", 100, [
      value("none", 100, 40, 1),
    ]),
    dimension("code.shell-prompt", "too-few-docs", undefined, 3, [
      value("none", 3, 2, 1),
    ]),
    dimension("code.lang-tag", "convention", "present", 10, [
      value("present", 10, 5, 1, shellEvidence),
    ]),
    dimension("ui.format", "convention", "bold", 10, [value("bold", 10, 5, 1)]),
    dimension("shape.intro", "no-clear-convention", undefined, 0, []),
  ];
  return baseReport({
    prod: {
      branch: "main",
      ref: "refs/remotes/origin/main",
      commit: "0123456789abcdef0123456789abcdef01234567",
      committedAt: "2026-11-26T14:03:11+01:00",
    },
    settings: {
      threshold: 0.8,
      minDocs: 5,
      docTypeMinDocs: 5,
      frontmatterKey: "content_type",
    },
    totals: {
      listedDocs: 1500,
      analysedDocs: 1200,
      skipped: 3,
      nonEnglish: 200,
      tooLarge: 1,
      missing: 2,
      untypedDocs: 40,
    },
    conventionCount: 23,
    evidenceUnavailableDocs: 4,
    repo: {
      docs: 948,
      dimensions: repoDimensions,
      commonSections: [
        section("prerequisites", 61, 0.0643),
        section("what's next", 500, 0.5274),
        section("troubleshooting", 9, 0.0095),
      ],
    },
    docTypes: [
      docType({
        type: "tutorial",
        docs: 19,
        assignedBy: {
          frontmatter: 12,
          folder: 3,
          rules: [{ rule: 1, include: ["docs/api/**", "ref/*.md"], docs: 4 }],
        },
        differences: [
          dimension("heading.case.h1", "convention", "title", 20, [
            value("title", 20, 10, 1, [{ file: "docs/t.md", line: 1 }]),
          ]),
        ],
        commonSections: [section("objectives", 12, 0.6316)],
      }),
      docType({
        type: "concept",
        docs: 3,
        ownCounts: false,
        assignedBy: { frontmatter: 0, folder: 3, rules: [] },
      }),
      docType({ type: "empty", docs: 1, ownCounts: true }),
    ],
  });
}

describe("renderReportMarkdown", () => {
  it("says how old the prod snapshot is, from the given now", () => {
    const line = (now: Date): string | undefined =>
      renderReportMarkdown(baseReport(), { now })
        .split("\n")
        .find((l) => l.startsWith("Learned from"));
    expect(line(new Date("2026-11-29T14:03:11+01:00"))).toBe(
      "Learned from your prod branch, main, as it was on 26 Nov 2026 (3 days ago). Source: origin/main, commit 0123456.",
    );
    expect(line(new Date("2026-11-26T14:30:00+01:00"))).toBe(
      "Learned from your prod branch, main, as it was on 26 Nov 2026 (under an hour ago). Source: origin/main, commit 0123456.",
    );
  });

  describe("the recency line", () => {
    function recencyLineOf(recency: HouseStyleReport["recency"]): string {
      const lines = renderReportMarkdown(baseReport({ recency }), { now: NOW })
        .split("\n")
        .filter((l) => l !== "");
      const at = lines.findIndex((l) => l.startsWith("Learned from"));
      return lines[at + 1] ?? "";
    }

    const weighted = (halfLifeDays: number, complete = true) =>
      ({ kind: "weighted", halfLifeDays, complete }) as const;
    const equal = (reason: "shallow-clone" | "no-history" | "unavailable") =>
      ({ kind: "equal", reason }) as const;

    it("says newer pages count more, right after the snapshot line", () => {
      expect(recencyLineOf(weighted(730))).toBe(
        "Newer pages count more: a page last changed 2 years before this snapshot counts half as much.",
      );
    });

    it("says Tulis ran out of time when the dates are not complete", () => {
      expect(recencyLineOf(weighted(730, false))).toBe(
        "Newer pages count more: a page last changed 2 years before this snapshot counts half as much. Tulis ran out of time dating some pages, so they count as the oldest.",
      );
    });

    it("says why every page counts the same", () => {
      expect(recencyLineOf(equal("shallow-clone"))).toBe(
        "Every page counts the same: this is a shallow clone, so Tulis can't tell which pages are newer.",
      );
      expect(recencyLineOf(equal("no-history"))).toBe(
        "Every page counts the same: this clone's history is too short to tell which pages are newer.",
      );
      expect(recencyLineOf(equal("unavailable"))).toBe(
        "Every page counts the same: Tulis couldn't read when each page last changed.",
      );
    });

    it("writes the half-life in whole years or in days", () => {
      const span = (days: number): string =>
        recencyLineOf(weighted(days)).replace(
          /^Newer pages count more: a page last changed (.*) before this snapshot counts half as much\.$/,
          "$1",
        );
      expect(span(365)).toBe("1 year");
      expect(span(730)).toBe("2 years");
      expect(span(1)).toBe("1 day");
      expect(span(45)).toBe("45 days");
      expect(span(1000)).toBe("1,000 days");
      expect(span(36_500)).toBe("100 years");
    });
  });

  it("defaults now to the current time", () => {
    const text = renderReportMarkdown(baseReport());
    expect(text).toMatch(/as it was on 26 Nov 2026 \(\d+(,\d+)? days ago\)\./);
  });

  it("renders a full report", () => {
    expect(renderReportMarkdown(fullReport(), { now: NOW }))
      .toMatchInlineSnapshot(`
        "# House style report

        Learned from your prod branch, main, as it was on 26 Nov 2026 (3 days ago). Source: origin/main, commit 0123456.

        Newer pages count more: a page last changed 2 years before this snapshot counts half as much.

        Tulis learned 23 conventions from 1,200 docs.

        A convention is a style your docs use at least 80% of the time, in at least 5 docs.

        ## Terminology

        | What | Your house style | Share | Uses | Docs | Examples |
        | --- | --- | --- | --- | --- | --- |
        | Sign in | sign in | 95% | 38 of 40 | 20 | [docs/a.md line 3](docs/a.md#L3), [docs/b.md line 9](docs/b.md#L9) |
        | Sign in (verb) | No clear style: sign in 55%, log in 45% | 55% | 11 of 20 | 6 | [docs/c.md line 1](docs/c.md#L1), [docs/d.md line 2](docs/d.md#L2) |

        ## Headings

        | What | Your house style | Share | Uses | Docs | Examples |
        | --- | --- | --- | --- | --- | --- |
        | Page title case | Sentence case | 94% | 1,130 of 1,200 | 1,100 | [docs/h.md line 1](docs/h.md#L1) |
        | Lower heading case | No clear style: Sentence case 79%, Title case 20% | 79% | 796 of 1,000 | 700 |  |

        ## Procedures

        | What | Your house style | Share | Uses | Docs | Examples |
        | --- | --- | --- | --- | --- | --- |
        | Step numbering | Sequential (\`1. 2. 3.\`) | >99% | 299 of 300 | 100 |  |

        ## Notes and warnings

        | What | Your house style | Share | Uses | Docs | Examples |
        | --- | --- | --- | --- | --- | --- |
        | Note syntax | GitHub alert (\`> [!note]\`) | 100% | 50 of 50 | 25 |  |

        ## Code blocks

        | What | Your house style | Share | Uses | Docs | Examples |
        | --- | --- | --- | --- | --- | --- |
        | Language name for \`shell\` | \`bash\` | 90% | 90 of 100 | 40 |  |
        | Language name for \`text\` | \`none\` | 100% | 100 of 100 | 40 |  |
        | Language tag on code blocks | Present | 100% | 10 of 10 | 5 | [docs/my guide/a \\(1\\).md line 7](docs/my%20guide/a%20%281%29.md#L7) |

        Tulis shows the language tag habit but never flags a block without a tag: leaving the tag off is often a fair choice for that block, and Tulis can't tell it from a slip.

        ## UI labels

        | What | Your house style | Share | Uses | Docs | Examples |
        | --- | --- | --- | --- | --- | --- |
        | UI label format | Bold | 100% | 10 of 10 | 5 |  |

        ## Page shape

        | What | Your house style | Share | Uses | Docs | Examples |
        | --- | --- | --- | --- | --- | --- |
        | Intro paragraph after the title | No clear style |  |  |  |  |

        ## Other

        | What | Your house style | Share | Uses | Docs | Examples |
        | --- | --- | --- | --- | --- | --- |
        | zzz.custom | odd\\|value | 100% | 10 of 10 | 4 |  |

        Tulis left out 2 more checks because too few docs use them to tell your style. Run tulis report --format json to see them.

        ## Common sections

        - Prerequisites: 61 of 948 docs (6%)
        - What's next: 500 of 948 docs (53%)
        - Troubleshooting: 9 of 948 docs (<1%)

        ## Doc types

        | Doc type | Docs | How Tulis knew the type | Compared with |
        | --- | --- | --- | --- |
        | tutorial | 19 | The "content_type" field at the top of the page (12), Folder name (3), Rule 1 in .tulis/config.yaml: docs/api/\\*\\*, ref/\\*.md (4) | Docs of this type |
        | concept | 3 | Folder name (3) | All your docs (this type has fewer than 5) |
        | empty | 1 |  | Docs of this type |

        ### tutorial

        Where these docs differ from the rest of your docs:

        | What | Your house style | Share | Uses | Docs | Examples |
        | --- | --- | --- | --- | --- | --- |
        | Page title case | Title case | 100% | 20 of 20 | 10 | [docs/t.md line 1](docs/t.md#L1) |

        Common sections:

        - Objectives: 12 of 19 docs (63%)

        ## Docs Tulis didn't count

        - 3 docs skipped
        - 200 docs not in English
        - 1 file over the size limit
        - 2 files missing from this copy of the repo
        - 40 docs with no doc type
        - 4 docs Tulis couldn't use for examples
        "
      `);
  });

  it("renders a too-few-docs report with singular wording", () => {
    const report = baseReport({
      tooFewDocs: { found: 1, needed: 5 },
      conventionCount: 1,
      totals: { ...baseReport().totals, analysedDocs: 1 },
      settings: {
        threshold: 0.8,
        minDocs: 1,
        docTypeMinDocs: 5,
        frontmatterKey: undefined,
      },
    });
    expect(renderReportMarkdown(report, { now: NOW })).toMatchInlineSnapshot(`
      "# House style report

      Learned from your prod branch, main, as it was on 26 Nov 2026 (3 days ago). Source: origin/main, commit 0123456.

      Newer pages count more: a page last changed 2 years before this snapshot counts half as much.

      Tulis learned 1 convention from 1 doc. Tulis needs at least 5 docs to learn conventions and found 1. The report still lists what it found.

      A convention is a style your docs use at least 80% of the time, in at least 1 doc.

      ## Terminology

      No wording checks yet. They arrive with Tulis's built-in list of word groups.
      "
    `);
  });

  it("renders an empty report with no optional sections", () => {
    expect(renderReportMarkdown(baseReport(), { now: NOW }))
      .toMatchInlineSnapshot(`
        "# House style report

        Learned from your prod branch, main, as it was on 26 Nov 2026 (3 days ago). Source: origin/main, commit 0123456.

        Newer pages count more: a page last changed 2 years before this snapshot counts half as much.

        Tulis learned 0 conventions from 0 docs.

        A convention is a style your docs use at least 80% of the time, in at least 5 docs.

        ## Terminology

        No wording checks yet. They arrive with Tulis's built-in list of word groups.
        "
      `);
  });

  it("uses singular wording in the not counted lines", () => {
    const report = baseReport({
      totals: {
        listedDocs: 6,
        analysedDocs: 1,
        skipped: 1,
        nonEnglish: 1,
        tooLarge: 1,
        missing: 1,
        untypedDocs: 1,
      },
      evidenceUnavailableDocs: 1,
    });
    expect(renderReportMarkdown(report, { now: NOW })).toMatchInlineSnapshot(`
      "# House style report

      Learned from your prod branch, main, as it was on 26 Nov 2026 (3 days ago). Source: origin/main, commit 0123456.

      Newer pages count more: a page last changed 2 years before this snapshot counts half as much.

      Tulis learned 0 conventions from 1 doc.

      A convention is a style your docs use at least 80% of the time, in at least 5 docs.

      ## Terminology

      No wording checks yet. They arrive with Tulis's built-in list of word groups.

      ## Docs Tulis didn't count

      - 1 doc skipped
      - 1 doc not in English
      - 1 file over the size limit
      - 1 file missing from this copy of the repo
      - 1 doc with no doc type
      - 1 doc Tulis couldn't use for examples
      "
    `);
  });

  function shareCells(
    entries: readonly [number, number][],
    threshold = 0.8,
  ): (string | undefined)[] {
    const report = baseReport({
      settings: { ...baseReport().settings, threshold },
      repo: {
        docs: 1,
        commonSections: [],
        dimensions: entries.map(([share, observations], i) =>
          dimension(`a.n${String(i)}`, "convention", "x", 1000, [
            value("x", observations, 1, share),
          ]),
        ),
      },
    });
    return renderReportMarkdown(report, { now: NOW })
      .split("\n")
      .filter((line) => line.startsWith("| a"))
      .map((r) => r.split(" | ")[2]);
  }

  it("rounds shares to the nearest whole percent", () => {
    expect(
      shareCells([
        [0.004, 4],
        [1, 1000],
        [0.58, 580],
        [0, 0],
        [0.9417, 942],
        [0.9967, 997],
        [0.01, 10],
        [0.0149, 15],
        [0.805, 805],
        [0.8049, 805],
      ]),
    ).toEqual([
      "<1%",
      "100%",
      "58%",
      "0%",
      "94%",
      ">99%",
      "1%",
      "1%",
      "81%",
      "80%",
    ]);
  });

  it("rounds a half up at 0.5", () => {
    // 0.795 is below the 0.9 threshold here, so only rounding applies.
    expect(shareCells([[0.795, 795]], 0.9)).toEqual(["80%"]);
  });

  it("never shows a share below the threshold at the threshold percent", () => {
    expect(shareCells([[0.796, 796]])).toEqual(["79%"]);
    expect(shareCells([[0.799999, 799]])).toEqual(["79%"]);
    // 0.795 rounds to 80 (a half rounds up) but is below the threshold.
    expect(shareCells([[0.795, 795]])).toEqual(["79%"]);
    // At the threshold (within 1e-9) it shows the threshold percent.
    expect(shareCells([[0.8, 800]])).toEqual(["80%"]);
    expect(shareCells([[0.8 - 5e-10, 800]])).toEqual(["80%"]);
    // Above 0.8 nothing changes.
    expect(shareCells([[0.804, 804]])).toEqual(["80%"]);
    // A lower share is not touched.
    expect(shareCells([[0.794, 794]])).toEqual(["79%"]);
    // The cap follows the threshold.
    expect(shareCells([[0.896, 896]], 0.9)).toEqual(["89%"]);
    expect(shareCells([[0.804, 804]], 0.805)).toEqual(["80%"]);
  });

  it("applies the cap to split values and common sections", () => {
    const report = baseReport({
      repo: {
        docs: 1000,
        commonSections: [section("intro", 796, 0.796)],
        dimensions: [
          dimension("a.split", "no-clear-convention", undefined, 1000, [
            value("x", 796, 1, 0.796),
            value("y", 204, 1, 0.204),
          ]),
        ],
      },
    });
    const text = renderReportMarkdown(report, { now: NOW });
    expect(text).toContain("x 79%, y 20%");
    expect(text).toContain("- Intro: 796 of 1,000 docs (79%)");
  });

  it("shows >99% for a share that is not unanimous", () => {
    expect(
      shareCells([
        [40923 / 40927, 40923],
        [2799 / 2799, 2799],
        [199 / 200, 199],
        [1989 / 2000, 1989],
      ]),
    ).toEqual([">99%", "100%", ">99%", "99%"]);
  });

  it("shows >99% for every threshold", () => {
    expect(shareCells([[999 / 1000, 999]], 1)).toEqual([">99%"]);
    expect(shareCells([[999 / 1000, 999]], 0.9)).toEqual([">99%"]);
    expect(shareCells([[1, 1000]], 1)).toEqual(["100%"]);
  });

  it("shows >99% in split values and common sections", () => {
    const report = baseReport({
      repo: {
        docs: 1000,
        commonSections: [section("intro", 999, 999 / 1000)],
        dimensions: [
          dimension("a.split", "no-clear-convention", undefined, 1000, [
            value("x", 999, 1, 999 / 1000),
            value("y", 1, 1, 1 / 1000),
          ]),
        ],
      },
    });
    const text = renderReportMarkdown(report, { now: NOW });
    expect(text).toContain("x >99%, y <1%");
    expect(text).toContain("- Intro: 999 of 1,000 docs (>99%)");
  });

  it("uses comma thousands separators", () => {
    const report = baseReport({
      conventionCount: 1234567,
      totals: { ...baseReport().totals, analysedDocs: 1000 },
    });
    expect(renderReportMarkdown(report, { now: NOW })).toContain(
      "Tulis learned 1,234,567 conventions from 1,000 docs.",
    );
  });

  it("cuts the doc type table at 50 rows", () => {
    const docTypes = Array.from({ length: 52 }, (_, i) =>
      docType({ type: `t${String(i)}`, docs: 2, ownCounts: true }),
    );
    const text = renderReportMarkdown(baseReport({ docTypes }));
    const rows = text.split("\n").filter((line) => line.startsWith("| t"));
    expect(rows).toHaveLength(50);
    expect(text).toContain("and 2 more doc types with 4 docs\n");
    const one = renderReportMarkdown(
      baseReport({
        docTypes: [...docTypes.slice(0, 50), docType({ type: "z", docs: 1 })],
      }),
    );
    expect(one).toContain("and 1 more doc type with 1 doc\n");
  });

  it("ends with one newline and has no trailing spaces", () => {
    const text = renderReportMarkdown(fullReport(), { now: NOW });
    expect(text.endsWith("\n")).toBe(true);
    expect(text.endsWith("\n\n")).toBe(false);
    expect(text).not.toMatch(/ \n/);
    expect(text).not.toMatch(/\r/);
  });
});

describe("renderReportMarkdown categories", () => {
  function tooFew(name: string): ReportDimension {
    return dimension(name, "too-few-docs", undefined, 2, [value("x", 2, 1, 1)]);
  }
  function decided(name: string): ReportDimension {
    return dimension(name, "convention", "x", 10, [value("x", 10, 5, 1)]);
  }
  function render(dimensions: ReportDimension[]): string {
    return renderReportMarkdown(
      baseReport({ repo: { docs: 10, dimensions, commonSections: [] } }),
      { now: NOW },
    );
  }

  it("leaves a too-few-docs row out of its category table", () => {
    const text = render([
      decided("term.a"),
      tooFew("term.b"),
      decided("ui.format"),
    ]);
    expect(text).toContain("| A |");
    expect(text).not.toContain("| B |");
    expect(text).not.toContain("Not enough docs to tell");
    expect(text).toContain(
      "Tulis left out 1 more check because too few docs use it to tell your style. Run tulis report --format json to see it.",
    );
  });

  it("leaves out a category whose rows are all too few docs, with its heading", () => {
    const text = render([
      decided("term.a"),
      tooFew("heading.case.h1"),
      tooFew("heading.end-punct"),
    ]);
    expect(text).toContain("## Terminology");
    expect(text).not.toContain("## Headings");
    expect(text).toContain(
      "Tulis left out 2 more checks because too few docs use them to tell your style. Run tulis report --format json to see them.",
    );
  });

  it("puts the count line after the last category and before common sections", () => {
    const report = baseReport({
      repo: {
        docs: 10,
        dimensions: [decided("term.a"), tooFew("ui.format")],
        commonSections: [section("intro", 8, 0.8)],
      },
    });
    const text = renderReportMarkdown(report, { now: NOW });
    const line = text.indexOf("Tulis left out 1 more check");
    expect(line).toBeGreaterThan(text.indexOf("## Terminology"));
    expect(line).toBeLessThan(text.indexOf("## Common sections"));
  });

  it("has no count line when nothing has too few docs", () => {
    expect(render([decided("term.a")])).not.toContain("Tulis left out");
  });

  it("does not list too-few-docs rows in doc type tables", () => {
    const report = baseReport({
      docTypes: [
        docType({
          type: "guide",
          differences: [tooFew("term.z"), decided("ui.format")],
        }),
      ],
    });
    const text = renderReportMarkdown(report, { now: NOW });
    expect(text).not.toContain("Not enough docs to tell");
    expect(text).not.toContain("| Z |");
    expect(text).toContain("| UI label format |");
  });

  const WORD_GROUPS =
    "No wording checks yet. They arrive with Tulis's built-in list of word groups.";

  it("explains an absent Terminology category in its place", () => {
    const text = render([decided("heading.case.h1"), decided("ui.format")]);
    expect(text).toContain(`## Terminology\n\n${WORD_GROUPS}\n\n## Headings`);
  });

  it("does not add the word groups line when term dimensions exist", () => {
    expect(render([decided("term.a")])).not.toContain(WORD_GROUPS);
    // Only too-few term rows: the category goes, with no explanation.
    const text = render([tooFew("term.a"), decided("ui.format")]);
    expect(text).not.toContain(WORD_GROUPS);
    expect(text).not.toContain("## Terminology");
  });
});

describe("renderReportMarkdown note syntax and languages", () => {
  function syntaxRow(valueName: string, spelling: string | undefined): string {
    const report = baseReport({
      repo: {
        docs: 10,
        commonSections: [],
        dimensions: [
          dimension("admonition.syntax", "convention", valueName, 10, [
            value(valueName, 10, 5, 1, [], spelling),
          ]),
        ],
      },
    });
    return (
      renderReportMarkdown(report, { now: NOW })
        .split("\n")
        .find((l) => l.startsWith("| Note syntax")) ?? ""
    );
  }

  it("shows the repo's own marker for the three syntaxes", () => {
    expect(syntaxRow("github-alert", "> [!note]")).toContain(
      "| GitHub alert (`> [!note]`) |",
    );
    expect(syntaxRow("github-alert", "> [!WARNING]")).toContain(
      "| GitHub alert (`> [!WARNING]`) |",
    );
    expect(syntaxRow("hugo-shortcode", "{{% note %}}")).toContain(
      "| Hugo shortcode (`{{% note %}}`) |",
    );
    expect(syntaxRow("hugo-shortcode", "{{< note >}}")).toContain(
      "| Hugo shortcode (`{{< note >}}`) |",
    );
    expect(syntaxRow("directive", ":::note")).toContain(
      "| Directive (`:::note`) |",
    );
  });

  it("keeps the fixed example without a spelling", () => {
    expect(syntaxRow("github-alert", undefined)).toContain(
      "| GitHub alert (`> [!NOTE]`) |",
    );
    expect(syntaxRow("hugo-shortcode", undefined)).toContain(
      "| Hugo shortcode (`{{< note >}}`) |",
    );
    expect(syntaxRow("directive", undefined)).toContain(
      "| Directive (`:::note`) |",
    );
  });

  it("ignores a spelling on the other syntaxes", () => {
    expect(syntaxRow("blockquote-label", "> [!note]")).toContain(
      "| Blockquote label (`> **Note:**`) |",
    );
  });

  it("shows language names in code style, including none", () => {
    const report = baseReport({
      repo: {
        docs: 10,
        commonSections: [],
        dimensions: [
          dimension(
            "code.lang-name.shell",
            "no-clear-convention",
            undefined,
            10,
            [value("none", 6, 5, 0.6), value("sh|`x", 4, 5, 0.4)],
          ),
        ],
      },
    });
    const text = renderReportMarkdown(report, { now: NOW });
    expect(text).toContain("| Language name for `shell` |");
    expect(text).toContain("`none` 60%");
    expect(text).toContain("``sh\\|`x`` 40%");
  });

  it("shows three evidence links per value in the Markdown", () => {
    const evidence = [1, 2, 3, 4, 5].map((n) => ({
      file: `docs/f${String(n)}.md`,
      line: n,
    }));
    const report = baseReport({
      repo: {
        docs: 10,
        commonSections: [],
        dimensions: [
          dimension("ui.format", "convention", "bold", 10, [
            value("bold", 10, 5, 1, evidence),
          ]),
        ],
      },
    });
    const row =
      renderReportMarkdown(report, { now: NOW })
        .split("\n")
        .find((l) => l.startsWith("| UI label format")) ?? "";
    expect(row.match(/\]\(docs\//g)).toHaveLength(3);
    expect(row).toContain("docs/f3.md line 3");
    expect(row).not.toContain("docs/f4.md");
  });
});

describe("renderReportMarkdown section names", () => {
  it("shows the display name, escaped, and a heading placeholder in code style", () => {
    const report = baseReport({
      repo: {
        docs: 100,
        dimensions: [],
        commonSections: [
          section("gitlab runner", 20, 0.2, "GitLab runner"),
          section("a_b *x*", 10, 0.1, "A_b *x*"),
          {
            name: '{{% heading "odd" %}}',
            displayName: '{{% heading "odd" %}}',
            docs: 9,
            share: 0.09,
          },
        ],
      },
    });
    const text = renderReportMarkdown(report, { now: NOW });
    expect(text).toContain("- GitLab runner: 20 of 100 docs (20%)");
    expect(text).toContain("- A_b \\*x\\*: 10 of 100 docs (10%)");
    expect(text).toContain('- `{{% heading "odd" %}}`: 9 of 100 docs (9%)');
  });
});

describe("renderReportMarkdown plain wording", () => {
  function docTypeLines(
    settingsKey: string | undefined,
    type: ReportDocType,
  ): string[] {
    const report = baseReport({
      settings: {
        threshold: 0.8,
        minDocs: 5,
        docTypeMinDocs: 5,
        frontmatterKey: settingsKey,
      },
      docTypes: [type],
    });
    return renderReportMarkdown(report, { now: NOW }).split("\n");
  }

  it("says a field at the top of the page when no key is set", () => {
    const lines = docTypeLines(
      undefined,
      docType({
        type: "guide",
        assignedBy: { frontmatter: 3, folder: 0, rules: [] },
      }),
    );
    expect(lines).toContain(
      "| guide | 10 | A field at the top of the page (3) | Docs of this type |",
    );
  });

  it("names the key, escaped, when a key is set", () => {
    const lines = docTypeLines(
      "a|b",
      docType({
        type: "guide",
        assignedBy: { frontmatter: 3, folder: 0, rules: [] },
      }),
    );
    expect(lines).toContain(
      '| guide | 10 | The "a\\|b" field at the top of the page (3) | Docs of this type |',
    );
  });

  it("shows a rule part and joins two parts with a comma", () => {
    const lines = docTypeLines(
      undefined,
      docType({
        type: "guide",
        assignedBy: {
          frontmatter: 0,
          folder: 6,
          rules: [{ rule: 1, include: ["docs/how-to/**"], docs: 4 }],
        },
      }),
    );
    expect(lines).toContain(
      "| guide | 10 | Folder name (6), Rule 1 in .tulis/config.yaml: docs/how-to/\\*\\* (4) | Docs of this type |",
    );
  });

  it("says the same words for a decided convention with no winner", () => {
    const report = baseReport({
      repo: {
        docs: 10,
        commonSections: [],
        dimensions: [dimension("ui.format", "convention", undefined, 0, [])],
      },
    });
    const text = renderReportMarkdown(report, { now: NOW });
    expect(text).toContain("| UI label format | No clear style |");
  });

  it("uses the plural for three checks left out", () => {
    const tooFewDimension = (name: string): ReportDimension =>
      dimension(name, "too-few-docs", undefined, 0, []);
    const report = baseReport({
      repo: {
        docs: 10,
        commonSections: [],
        dimensions: [
          tooFewDimension("heading.case.h1"),
          tooFewDimension("heading.end-punct"),
          tooFewDimension("ui.format"),
        ],
      },
    });
    expect(renderReportMarkdown(report, { now: NOW })).toContain(
      "Tulis left out 3 more checks because too few docs use them to tell your style. Run tulis report --format json to see them.",
    );
  });

  it("uses the singular for the missing and large file lines and the plural docs", () => {
    const base = baseReport();
    const report = baseReport({
      totals: { ...base.totals, nonEnglish: 2, tooLarge: 2, missing: 1 },
      evidenceUnavailableDocs: 2,
    });
    const text = renderReportMarkdown(report, { now: NOW });
    expect(text).toContain("- 2 docs not in English");
    expect(text).toContain("- 2 files over the size limit");
    expect(text).toContain("- 1 file missing from this copy of the repo");
    expect(text).toContain("- 2 docs Tulis couldn't use for examples");
  });
});

describe("renderReportMarkdown report-only checks", () => {
  const SENTENCE =
    "Tulis shows the language tag habit but never flags a block without a tag: leaving the tag off is often a fair choice for that block, and Tulis can't tell it from a slip.";
  const tag = (status: ReportDimension["status"]): ReportDimension =>
    dimension(
      "code.lang-tag",
      status,
      status === "convention" ? "present" : undefined,
      10,
      [value("present", 10, 5, 1)],
    );
  const fence = dimension("code.fence", "convention", "backtick", 10, [
    value("backtick", 10, 5, 1),
  ]);
  function render(
    dimensions: ReportDimension[],
    docTypes: ReportDocType[] = [],
  ): string[] {
    return renderReportMarkdown(
      baseReport({
        repo: { docs: 10, dimensions, commonSections: [] },
        docTypes,
      }),
      { now: NOW },
    ).split("\n");
  }

  it("writes the sentence once, right after the Code blocks table", () => {
    const lines = render([fence, tag("convention")]);
    expect(lines.filter((l) => l === SENTENCE)).toHaveLength(1);
    const at = lines.indexOf(SENTENCE);
    expect(lines[at - 1]).toBe("");
    expect(lines[at - 2]).toMatch(/^\| Language tag on code blocks \|/);
    expect(lines[at + 1]).toBe("");
  });

  it("shows the sentence for a decided row that has no clear style", () => {
    const lines = render([tag("no-clear-convention")]);
    expect(lines.filter((l) => l === SENTENCE)).toHaveLength(1);
  });

  it("leaves the sentence out when the row is too-few-docs or absent", () => {
    expect(render([fence, tag("too-few-docs")])).not.toContain(SENTENCE);
    expect(render([fence])).not.toContain(SENTENCE);
  });

  it("never writes the sentence in the doc type sections", () => {
    const type = docType({
      type: "guide",
      docs: 10,
      ownCounts: true,
      differences: [tag("convention")],
    });
    const lines = render([fence], [type]);
    expect(lines).not.toContain(SENTENCE);
    expect(
      lines.some((l) => l.startsWith("| Language tag on code blocks |")),
    ).toBe(true);
  });

  it("has a sentence for every report-only check", () => {
    for (const check of REPORT_ONLY_CHECKS) {
      expect(REPORT_ONLY_SENTENCES.get(check)).toBeTruthy();
    }
    expect(REPORT_ONLY_SENTENCES.get("code.lang-tag")).toBe(SENTENCE);
  });
});

describe("renderReportMarkdown with chosen terms", () => {
  const place = (termDocs: number, docs: number, suffix = "") => ({
    dimension: `term.x${suffix}`,
    termDocs,
    docs,
  });
  const before = (termDocs: number, docs: number) =>
    place(termDocs, docs, ".before-noun");
  const after = (termDocs: number, docs: number) =>
    place(termDocs, docs, ".elsewhere");
  const term = (
    name: string,
    places: TeamTerm["places"],
    settled = false,
  ): TeamTerm => ({ groupId: "x", term: name, places, settled });

  const render = (overrides: Partial<HouseStyleReport>): string =>
    renderReportMarkdown(baseReport(overrides), { now: NOW });

  function terminology(markdown: string): string {
    const start = markdown.indexOf("## Terminology");
    const end = markdown.indexOf("\n## ", start + 1);
    return markdown.slice(start, end < 0 ? undefined : end).trimEnd();
  }

  it.each([
    [
      "one check",
      term("project", [place(6, 40)]),
      "- project: used in 6 of the 40 docs where this comes up.",
    ],
    [
      "one doc, large counts",
      term("project", [place(1, 1)]),
      "- project: used in 1 of the 1 doc where this comes up.",
    ],
    [
      "large counts",
      term("project", [place(1200, 3400)]),
      "- project: used in 1,200 of the 3,400 docs where this comes up.",
    ],
    [
      "both places",
      term("dropdown", [before(6, 40), after(3, 12)]),
      "- dropdown: before a noun, used in 6 of the 40 docs where this comes up; elsewhere, used in 3 of 12.",
    ],
    [
      "both places, large counts",
      term("dropdown", [before(1200, 3400), after(1500, 2600)]),
      "- dropdown: before a noun, used in 1,200 of the 3,400 docs where this comes up; elsewhere, used in 1,500 of 2,600.",
    ],
    [
      "before a noun only",
      term("real-time", [before(1, 9)]),
      "- real-time (before a noun): used in 1 of the 9 docs where this comes up.",
    ],
    [
      "one of two places with docs",
      term("dropdown", [before(0, 0), after(3, 12)]),
      "- dropdown (elsewhere): used in 3 of the 12 docs where this comes up.",
    ],
    [
      "no docs",
      term("frontend", [before(0, 0), after(0, 0)]),
      "- frontend: none of your docs use this or the words it replaces yet.",
    ],
    [
      "settled",
      term("sign in", [place(40, 40)], true),
      '- sign in: your docs follow this now. You can remove its "preferred" line from .tulis/variants.yaml.',
    ],
  ])("writes the line for %s", (_name, entry, line) => {
    expect(terminology(render({ teamTerms: [entry] }))).toBe(
      `## Terminology\n\nTerms your team chose:\n\n${line}`,
    );
  });

  const covered = (name: string, status: ReportDimension["status"]) => ({
    ...dimension(name, status, "workspace", 10, [
      value("workspace", 10, 10, 1),
    ]),
    teamChoice: "project",
  });
  const other = dimension("term.other", "convention", "other", 10, [
    value("other", 10, 10, 1),
  ]);
  const repo = (dimensions: ReportDimension[]) => ({
    docs: 10,
    dimensions,
    commonSections: [],
  });
  const terms = [term("project", [place(1, 10)])];

  it("keeps covered checks out of the table and the left out count", () => {
    const markdown = render({
      repo: repo([
        covered("term.x", "convention"),
        covered("term.y", "too-few-docs"),
        other,
      ]),
      teamTerms: terms,
    });
    const section = terminology(markdown);
    expect(section).toContain("| other |");
    expect(section).not.toContain("workspace");
    expect(section.indexOf("| other |")).toBeLessThan(
      section.indexOf("Terms your team chose:"),
    );
    expect(markdown).not.toContain("left out");
    expect(markdown).not.toContain("No wording checks yet");
  });

  it("lists the terms once, under Terminology only", () => {
    const markdown = render({
      repo: repo([
        other,
        dimension("heading.case.h1", "too-few-docs", "", 1, []),
      ]),
      teamTerms: terms,
    });
    expect(markdown.split("Terms your team chose:")).toHaveLength(2);
    expect(terminology(markdown)).toContain("Terms your team chose:");
  });

  it("has no table when every word check is covered", () => {
    const section = terminology(
      render({
        repo: repo([covered("term.x", "convention")]),
        teamTerms: terms,
      }),
    );
    expect(section).not.toContain("|");
    expect(section).toContain("Terms your team chose:");
  });
});
