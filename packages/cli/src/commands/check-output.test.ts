import type {
  Confidence,
  CountsScope,
  NearMatch,
  EvidenceLine,
  Observation,
  ReportDimension,
  ReportValue,
  UndecidedCheck,
} from "@tulis/pena";
import { stripVTControlCharacters } from "node:util";
import { describe, expect, it } from "vitest";
import { styleFor } from "../style.js";
import {
  checkWarningLines,
  renderCheckJson as renderReportJson,
  renderCheckReportText,
  renderCheckText,
} from "./check-output.js";
import type {
  CheckResult,
  CheckRun,
  CheckWarning,
  LinesChecked,
  NotCheckedReason,
  ReportedFlag,
} from "./check-result.js";
import { orderReportedFlags } from "./check-result.js";

/** The JSON of a run of one page. */
function renderCheckJson(
  value: CheckRun,
  options: { readonly tulisVersion: string },
): string {
  return renderReportJson(
    { run: value, pages: [value], failOn: "none", failed: false },
    { ...options, elapsedMs: 0, docsCompared: 0, fixable: new Set() },
  );
}

/** The flags of the only page in the JSON. */
function flagsOf(json: string): Record<string, unknown>[] {
  const parsed = JSON.parse(json) as {
    pages: { flags: Record<string, unknown>[] }[];
  };
  return parsed.pages[0]?.flags ?? [];
}

/** A flag's confidence when a test does not care about it. */
const HINT: Confidence = { score: 0.5, level: "hint", inputs: [] };

function value(name: string, docs: number): ReportValue {
  return {
    value: name,
    observations: docs,
    docs,
    share: 0,
    evidence: [],
    spelling: undefined,
  };
}

function decision(
  dimension: string,
  winner: string | undefined,
  values: readonly ReportValue[],
  docs: number,
  otherValues = 0,
): ReportDimension {
  return {
    dimension,
    status: winner === undefined ? "no-clear-convention" : "convention",
    winner,
    totalObservations: docs,
    docs,
    values,
    otherValues,
    otherObservations: 0,
  };
}

function observation(
  dimension: string,
  valueText: string,
  line: number,
  text = "x",
): Observation {
  return {
    dimension,
    value: valueText,
    range: { start: 0, end: 1 },
    line,
    text,
  };
}

function flag(options: {
  readonly dimension: string;
  readonly found: string;
  readonly winner: string;
  readonly line: number;
  readonly values: readonly ReportValue[];
  readonly docs: number;
  readonly scope: CountsScope;
  readonly evidence?: readonly EvidenceLine[];
  readonly column?: number;
  readonly confidence?: Confidence;
}): ReportedFlag {
  const column = options.column ?? 9;
  return {
    kind: "check",
    flag: {
      observation: observation(options.dimension, options.found, options.line),
      winner: options.winner,
      verdict: {
        dimension: options.dimension,
        scope: options.scope,
        decision: decision(
          options.dimension,
          options.winner,
          options.values,
          options.docs,
        ),
      },
      confidence: options.confidence ?? HINT,
    },
    range: {
      start: { line: options.line, column },
      end: { line: options.line, column: column + 5 },
    },
    evidence: options.evidence ?? [],
  };
}

function undecided(
  dimension: string,
  values: readonly ReportValue[],
  lines: readonly number[],
  otherValues = 0,
): UndecidedCheck {
  const docs = values.reduce((sum, entry) => sum + entry.docs, 0);
  return {
    verdict: {
      dimension,
      scope: { kind: "repo", reason: "no-doc-type" },
      decision: decision(dimension, undefined, values, docs, otherValues),
    },
    observations: lines.map((line) => observation(dimension, "x", line)),
  };
}

function run(result: CheckResult, extra: Partial<CheckRun> = {}): CheckRun {
  return {
    file: "docs/guides/sso.md",
    scopeOption: "changed",
    prodBranch: "main",
    prodRef: "refs/remotes/origin/main",
    prodCommit: "0123456789abcdef0123456789abcdef01234567",
    notes: [],
    warnings: [],
    result,
    ...extra,
  };
}

function checked(
  options: {
    readonly linesChecked?: LinesChecked;
    readonly docType?: string | undefined;
    readonly flags?: readonly ReportedFlag[];
    readonly noClearConvention?: readonly UndecidedCheck[];
  } = {},
): CheckResult {
  return {
    kind: "checked",
    linesChecked: options.linesChecked ?? { kind: "changed" },
    docType: "docType" in options ? options.docType : "guides",
    flags: options.flags ?? [],
    noClearConvention: options.noClearConvention ?? [],
  };
}

const DOC_TYPE_SCOPE: CountsScope = { kind: "doc-type", docType: "guides" };

function signInFlag(
  scope: CountsScope = DOC_TYPE_SCOPE,
  evidence?: readonly EvidenceLine[],
  docs = 40,
  winnerDocs = 34,
): ReportedFlag {
  return flag({
    dimension: "term.sign-in",
    found: "login",
    winner: "log in",
    line: 40,
    values: [value("log in", winnerDocs), value("login", 6)],
    docs,
    scope,
    ...(evidence === undefined ? {} : { evidence }),
  });
}

const TWO_EXAMPLES: readonly EvidenceLine[] = [
  {
    file: "docs/guides/install.md",
    line: 12,
    text: "Log in to the admin portal.",
  },
  {
    file: "docs/admin/users.md",
    line: 8,
    text: "Log in as an administrator.",
  },
];

describe("renderCheckText", () => {
  const stepFlag = flag({
    dimension: "procedure.step-end-punct",
    found: "none",
    winner: "period",
    line: 1052,
    values: [value("period", 210), value("none", 50)],
    docs: 260,
    scope: DOC_TYPE_SCOPE,
    confidence: { score: 0.9, level: "strong", inputs: [] },
    evidence: [
      { file: "docs/guides/backup.md", line: 1030, text: "Select Save." },
    ],
  });
  const full = run(
    checked({
      flags: [signInFlag(DOC_TYPE_SCOPE, TWO_EXAMPLES), stepFlag],
      noClearConvention: [
        undecided(
          "heading.case.h2plus",
          [value("sentence", 12), value("title", 10)],
          [12],
        ),
      ],
    }),
  );

  it("prints the full output for two flags and a not-judged check", () => {
    expect(renderCheckText(full)).toBe(
      [
        "docs/guides/sso.md",
        "2 flags: 1 strong, 1 hint. Changed lines checked.",
        "",
        "  Line 40     Wording: Sign in      Hint    term.sign-in",
        '    You wrote    "login"',
        '    House style  "log in"',
        '    Used in      34 of 40 "guides" docs',
        '    Examples     docs/guides/install.md:12  "Log in to the admin portal."',
        '                 docs/admin/users.md:8  "Log in as an administrator."',
        "",
        "  Line 1,052  Step end punctuation  Strong  procedure.step-end-punct",
        "    You wrote    No punctuation",
        "    House style  Period",
        '    Used in      210 of 260 "guides" docs',
        '    Examples     docs/guides/backup.md:1030  "Select Save."',
        "",
        "Not judged, your docs are split",
        "",
        "  Line 12  Lower heading case  12 docs Sentence case, 10 Title case",
        "",
      ].join("\n"),
    );
  });

  it("lines a short page number up with a three-figure one", () => {
    expect(
      renderCheckText(run(checked({ flags: [signInFlag()] }))).split("\n")[3],
    ).toBe("  Line 40   Wording: Sign in  Hint  term.sign-in");
  });

  it("reads the same on a terminal once the colour codes are removed", () => {
    const style = styleFor({ write: () => true, isTTY: true }, {});
    const painted = renderCheckText(full, style);
    expect(stripVTControlCharacters(painted)).toBe(renderCheckText(full));
    expect(painted).toContain(style.bold("docs/guides/sso.md"));
    expect(painted).toContain(style.bold("Step end punctuation"));
    expect(painted).toContain(style.bold("Strong"));
    expect(painted).toContain(style.dim("procedure.step-end-punct"));
    expect(painted).toContain(style.dim("You wrote"));
    expect(painted).toContain(`${style.accent("Period")}\n`);
    expect(painted).toContain(
      style.dim('docs/guides/backup.md:1030  "Select Save."'),
    );
    expect(painted).not.toContain(style.bold("Hint"));
  });

  it("paints a suggestion, dims the note about doc types, keeps split checks plain", () => {
    const style = styleFor({ write: () => true, isTTY: true }, {});
    const allDocs = signInFlag({
      kind: "repo",
      reason: "too-few-docs-in-doc-type",
    });
    const painted = renderCheckText(
      run(
        checked({
          flags: [allDocs, rewriteFlag()],
          noClearConvention: [undecided("ui.format", [value("bold", 5)], [12])],
        }),
      ),
      style,
    );
    expect(painted).toContain(` 34 of 40 docs${style.dim(" (all doc types)")}`);
    expect(painted).toContain(
      `  ${style.accent("To begin, log in to the SAP portal.")}\n`,
    );
    expect(painted).toContain("  Line 12  UI label format  5 docs Bold\n");
  });

  it("writes no codes with NO_COLOR", () => {
    const style = styleFor(
      { write: () => true, isTTY: true },
      { NO_COLOR: "1" },
    );
    expect(renderCheckText(full, style)).toBe(renderCheckText(full));
  });

  it("prints just two lines when there is nothing to report", () => {
    expect(renderCheckText(run(checked()))).toBe(
      "docs/guides/sso.md\nNo flags. Changed lines checked.\n",
    );
  });

  it("puts the not-judged block after one blank line when there are no flags", () => {
    const text = renderCheckText(
      run(
        checked({
          noClearConvention: [
            undecided(
              "heading.case.h2plus",
              [value("sentence", 1), value("title", 1)],
              [3],
            ),
          ],
        }),
      ),
    );
    expect(text.split("\n")).toEqual([
      "docs/guides/sso.md",
      "No flags. Changed lines checked.",
      "",
      "Not judged, your docs are split",
      "",
      "  Line 3  Lower heading case  1 doc Sentence case, 1 Title case",
      "",
    ]);
  });

  it("words the counts and each scope", () => {
    const sentence = (
      linesChecked: LinesChecked,
      flags: readonly ReportedFlag[],
    ): string =>
      renderCheckText(run(checked({ linesChecked, flags }))).split("\n")[1] ??
      "";
    expect(sentence({ kind: "changed" }, [signInFlag()])).toBe(
      "1 flag: 1 hint. Changed lines checked.",
    );
    expect(sentence({ kind: "new-file" }, [stepFlag])).toBe(
      "1 flag: 1 strong. New page, every line checked.",
    );
    expect(sentence({ kind: "whole-page" }, [])).toBe(
      "No flags. Whole page checked.",
    );
    expect(
      sentence({ kind: "whole-page-fallback", reason: "no-head" }, [
        signInFlag(),
        signInFlag(),
      ]),
    ).toBe("2 flags: 2 hints. Whole page checked.");
  });

  it("leaves out the examples label when there is no evidence", () => {
    const text = renderCheckText(run(checked({ flags: [signInFlag()] })));
    expect(text).not.toContain("Examples");
    expect(text.endsWith('    Used in      34 of 40 "guides" docs\n')).toBe(
      true,
    );
  });

  it("says when a doc type page's counts came from all docs", () => {
    const usedIn = (scope: CountsScope, docType: string | undefined): string =>
      renderCheckText(run(checked({ flags: [signInFlag(scope)], docType })))
        .split("\n")
        .find((line) => line.includes("Used in")) ?? "";
    expect(usedIn({ kind: "repo", reason: "no-doc-type" }, "guides")).toBe(
      "    Used in      34 of 40 docs",
    );
    expect(
      usedIn({ kind: "repo", reason: "doc-type-not-in-prod" }, "guides"),
    ).toBe("    Used in      34 of 40 docs (all doc types)");
    expect(
      usedIn({ kind: "repo", reason: "too-few-docs-in-doc-type" }, "guides"),
    ).toBe("    Used in      34 of 40 docs (all doc types)");
    expect(
      usedIn({ kind: "repo", reason: "doc-type-not-in-prod" }, undefined),
    ).toBe("    Used in      34 of 40 docs");
  });

  it("uses doc, not docs, when the count is 1", () => {
    const text = renderCheckText(
      run(checked({ flags: [signInFlag(DOC_TYPE_SCOPE, undefined, 1, 1)] })),
    );
    expect(text).toContain('    Used in      1 of 1 "guides" doc\n');
    const repo = renderCheckText(
      run(
        checked({
          flags: [
            signInFlag(
              { kind: "repo", reason: "no-doc-type" },
              undefined,
              1,
              1,
            ),
          ],
        }),
      ),
    );
    expect(repo).toContain("    Used in      1 of 1 doc\n");
  });

  it("cuts long evidence at 100 characters without splitting an emoji", () => {
    const emoji = String.fromCodePoint(0x1f600);
    const long = `${"a".repeat(96)}${emoji}${"b".repeat(20)}`;
    const exact = "c".repeat(100);
    const text = renderCheckText(
      run(
        checked({
          flags: [
            signInFlag(DOC_TYPE_SCOPE, [
              { file: "a.md", line: 1, text: long },
              { file: "b.md", line: 2, text: exact },
              { file: "c.md", line: 3, text: `${"a".repeat(97)}${emoji}zzz` },
            ]),
          ],
        }),
      ),
    );
    expect(text).toContain(`a.md:1  "${"a".repeat(96)}${emoji}..."\n`);
    expect(text).toContain(`b.md:2  "${exact}"\n`);
    // Cut after 97 characters: the emoji is character 98, so it is dropped whole.
    expect(text).toContain(`c.md:3  "${"a".repeat(97)}..."\n`);
    expect(text).not.toContain("\ud83d...");
  });

  it("shows a named value without quotes", () => {
    const text = renderCheckText(
      run(
        checked({
          flags: [
            flag({
              dimension: "procedure.numbering",
              found: "all-ones",
              winner: "sequential",
              line: 5,
              values: [value("sequential", 3), value("all-ones", 1)],
              docs: 4,
              scope: DOC_TYPE_SCOPE,
            }),
          ],
        }),
      ),
    );
    expect(text).toContain("    You wrote    All ones (1. 1. 1.)\n");
    expect(text).toContain("    House style  Sequential (1. 2. 3.)\n");
  });

  it("lines up the not-judged checks: two values, three values, many lines", () => {
    const text = renderCheckText(
      run(
        checked({
          noClearConvention: [
            undecided(
              "heading.case.h1",
              [value("title", 1), value("sentence", 1)],
              [1, 1, 2],
            ),
            undecided(
              "term.sign-in",
              [value("log in", 5), value("login", 4), value("log-in", 3)],
              [12, 30],
            ),
            undecided(
              "term.email",
              [value("email", 5), value("e-mail", 4), value("Email", 3)],
              [17, 18, 19, 20],
              2,
            ),
            undecided(
              "ui.format",
              [value("bold", 5), value("quotes", 4)],
              [1, 3, 5, 7, 9, 11, 13],
            ),
          ],
        }),
      ),
    );
    const block = text.split("\n").slice(5, -1);
    expect(block).toEqual([
      "  Lines 1, 2                       Page title case   1 doc Title case, 1 Sentence case",
      '  Lines 12, 30                     Wording: Sign in  5 docs "log in", 4 "login", 1 other style',
      '  Lines 17 to 20                   Wording: Email    5 docs "email", 4 "e-mail", 3 other styles',
      "  Lines 1, 3, 5, 7, 9, and 2 more  UI label format   5 docs Bold, 4 Quotes",
    ]);
  });
});

describe("renderCheckText for pages that were not checked", () => {
  const text = (reason: NotCheckedReason): string =>
    renderCheckText(run({ kind: "not-checked", reason }));

  it("prints the path, then why", () => {
    expect(text({ kind: "not-markdown" })).toBe(
      "docs/guides/sso.md\nNot checked: not a Markdown page.\n",
    );
    expect(text({ kind: "too-large", size: 2_500_000, limit: 1_048_576 })).toBe(
      "docs/guides/sso.md\nNot checked: 2.4 MB, over the 1 MB limit (maxFileSize in .tulis/config.yaml).\n",
    );
  });

  it("paints only the path on a terminal", () => {
    const style = styleFor({ write: () => true, isTTY: true }, {});
    expect(
      renderCheckText(
        run({ kind: "not-checked", reason: { kind: "not-markdown" } }),
        style,
      ),
    ).toBe(
      `${style.bold("docs/guides/sso.md")}\nNot checked: not a Markdown page.\n`,
    );
  });
});

describe("renderCheckReportText", () => {
  const page = (file: string, result: CheckResult) => ({
    file,
    warnings: [],
    result,
  });
  const report = (pages: readonly ReturnType<typeof page>[]): string =>
    renderCheckReportText({
      run: run(checked()),
      pages,
      failOn: "none",
      failed: false,
    });
  const notMarkdown: CheckResult = {
    kind: "not-checked",
    reason: { kind: "not-markdown" },
  };

  it("prints one page with no summary line", () => {
    expect(report([page("a.md", checked())])).toBe(
      "a.md\nNo flags. Changed lines checked.\n",
    );
  });

  it("puts a blank line between pages and counts them at the end", () => {
    expect(
      report([
        page("a.md", checked({ flags: [signInFlag()] })),
        page("notes.txt", notMarkdown),
      ]),
    ).toBe(
      [
        "a.md",
        "1 flag: 1 hint. Changed lines checked.",
        "",
        "  Line 40   Wording: Sign in  Hint  term.sign-in",
        '    You wrote    "login"',
        '    House style  "log in"',
        '    Used in      34 of 40 "guides" docs',
        "",
        "notes.txt",
        "Not checked: not a Markdown page.",
        "",
        "2 pages: 1 checked, 1 not checked, 1 flag (1 hint)",
        "",
      ].join("\n"),
    );
  });

  it("counts pages when none was checked", () => {
    expect(
      report([page("a.txt", notMarkdown), page("b.txt", notMarkdown)]),
    ).toContain("\n\n2 pages: 0 checked, 2 not checked, no flags\n");
  });
});

describe("checkWarningLines", () => {
  const lines = (
    warnings: readonly CheckWarning[],
    extra: Partial<CheckRun> = {},
  ): string[] => checkWarningLines(run(checked(), { warnings, ...extra }));

  it("words each whole-page fallback reason", () => {
    const fallback = (
      reason: Extract<LinesChecked, { kind: "whole-page-fallback" }>["reason"],
    ): string[] =>
      checkWarningLines(
        run(checked({ linesChecked: { kind: "whole-page-fallback", reason } })),
      );
    expect(fallback("no-head")).toEqual([
      "Whole page checked: your branch has no commits yet.",
    ]);
    expect(fallback("no-merge-base")).toEqual([
      "Whole page checked: can't find where your branch left main (common in a shallow clone).",
    ]);
    expect(fallback("base-not-a-file")).toEqual([
      "Whole page checked: docs/guides/sso.md wasn't a normal file on main.",
    ]);
    expect(fallback("base-too-large")).toEqual([
      "Whole page checked: the version on main is over the size limit.",
    ]);
    expect(fallback("base-missing-object")).toEqual([
      "Whole page checked: this clone doesn't have the version on main.",
    ]);
    expect(fallback("too-many-changes")).toEqual([
      "Whole page checked: too many changes to compare.",
    ]);
  });

  it("words the prod copy and cache warnings", () => {
    const base =
      "Note: docs/guides/sso.md on main still counts toward your house style, because";
    expect(
      lines([
        { kind: "prod-copy-unavailable", problem: "missing-object" },
        { kind: "prod-copy-unavailable", problem: "too-large" },
        { kind: "prod-copy-unavailable", problem: "skipped" },
        { kind: "evidence-docs-unavailable", count: 1 },
        { kind: "evidence-docs-unavailable", count: 1234 },
        { kind: "more-ignore-comments", count: 1 },
        { kind: "more-ignore-comments", count: 5 },
      ]),
    ).toEqual([
      `${base} this clone doesn't have that version.`,
      `${base} that version is over the size limit.`,
      `${base} that version was skipped when read.`,
      "Note: 1 doc missing from the cache, so some examples may be too. Run tulis index.",
      "Note: 1,234 docs missing from the cache, so some examples may be too. Run tulis index.",
      "+ 1 more ignore comment problem",
      "+ 5 more ignore comment problems",
    ]);
  });

  it("puts the line of an ignore comment problem first", () => {
    expect(
      lines([
        {
          kind: "ignore-comment",
          warning: { code: "stray-end", line: 9, column: 1 },
        },
      ]),
    ).toEqual(["Line 9: tulis-ignore-end has no start, no effect."]);
  });

  it("orders notes, then the fallback line, then the warnings", () => {
    const result = checked({
      linesChecked: { kind: "whole-page-fallback", reason: "no-head" },
    });
    expect(
      checkWarningLines(
        run(result, {
          notes: ["Note one.", "Note two."],
          warnings: [{ kind: "evidence-docs-unavailable", count: 1 }],
        }),
      ),
    ).toEqual([
      "Note one.",
      "Note two.",
      "Whole page checked: your branch has no commits yet.",
      "Note: 1 doc missing from the cache, so some examples may be too. Run tulis index.",
    ]);
  });

  it("gives no lines when there is nothing to say", () => {
    expect(lines([])).toEqual([]);
  });
});

describe("renderCheckJson", () => {
  const render = (value: CheckRun): unknown =>
    JSON.parse(renderCheckJson(value, { tulisVersion: "1.2.3" })) as unknown;

  it("renders a checked run", () => {
    const output = renderCheckJson(
      run(
        checked({
          flags: [signInFlag(DOC_TYPE_SCOPE, TWO_EXAMPLES)],
          noClearConvention: [
            undecided(
              "heading.case.h2plus",
              [value("sentence", 12), value("title", 10)],
              [12, 30],
            ),
          ],
        }),
        { warnings: [{ kind: "evidence-docs-unavailable", count: 1 }] },
      ),
      { tulisVersion: "1.2.3" },
    );
    expect(output.endsWith("}\n")).toBe(true);
    expect(output).toContain('\n  "schemaVersion": 1,');
    expect(Object.keys(JSON.parse(output) as object)).toEqual([
      "schemaVersion",
      "tulisVersion",
      "prodRef",
      "prodCommit",
      "base",
      "scope",
      "failOn",
      "failed",
      "warnings",
      "pages",
      "command",
      "elapsedMs",
      "prodBranch",
      "docsCompared",
      "totals",
    ]);
    // New fields come after the ones scripts already read.
    const { pages } = JSON.parse(output) as {
      pages: { flags: object[]; noClearConvention: object[] }[];
    };
    const [page] = pages;
    expect(Object.keys(page ?? {}).slice(-3)).toEqual([
      "noClearConvention",
      "docType",
      "totals",
    ]);
    expect(Object.keys(page?.flags[0] ?? {}).slice(-5)).toEqual([
      "evidence",
      "foundText",
      "expectedText",
      "fixable",
      "historyFix",
    ]);
    expect(Object.keys(page?.noClearConvention[0] ?? {})).toEqual([
      "checkId",
      "name",
      "lines",
      "counts",
      "values",
    ]);
    expect(JSON.parse(output)).toEqual({
      schemaVersion: 1,
      tulisVersion: "1.2.3",
      prodRef: "origin/main",
      prodCommit: "0123456789abcdef0123456789abcdef01234567",
      base: null,
      scope: "changed",
      failOn: "none",
      failed: false,
      warnings: [],
      pages: [
        {
          file: "docs/guides/sso.md",
          checked: true,
          linesChecked: "changed",
          warnings: [
            "Note: 1 doc missing from the cache, so some examples may be too. Run tulis index.",
          ],
          flags: [
            {
              file: "docs/guides/sso.md",
              range: {
                start: { line: 40, col: 9 },
                end: { line: 40, col: 14 },
              },
              checkId: "term.sign-in",
              name: "Wording: Sign in",
              found: "login",
              expected: "log in",
              teamChoice: null,
              confidence: 0.5,
              level: "hint",
              dismissals: 0,
              counts: { "log in": 34, login: 6 },
              countsFrom: { kind: "doc-type", docType: "guides" },
              evidence: TWO_EXAMPLES,
              foundText: "login",
              expectedText: "log in",
              fixable: false,
              historyFix: null,
            },
          ],
          noClearConvention: [
            {
              checkId: "heading.case.h2plus",
              name: "Lower heading case",
              lines: [12, 30],
              counts: { sentence: 12, title: 10 },
              values: [
                { value: "sentence", text: "Sentence case", docs: 12 },
                { value: "title", text: "Title case", docs: 10 },
              ],
            },
          ],
          docType: "guides",
          totals: { flags: 1, strong: 0, hint: 1, fixable: 0 },
        },
      ],
      command: "check",
      elapsedMs: 0,
      prodBranch: "main",
      docsCompared: 0,
      totals: {
        pages: 1,
        pagesChecked: 1,
        flags: 1,
        strong: 0,
        hint: 1,
        fixable: 0,
      },
    });
  });

  it("reports a whole-page fallback as whole-page and a repo scope with its reason", () => {
    const parsed = render(
      run(
        checked({
          linesChecked: { kind: "whole-page-fallback", reason: "no-head" },
          flags: [signInFlag({ kind: "repo", reason: "no-doc-type" })],
        }),
        { scopeOption: "file" },
      ),
    ) as {
      scope: string;
      pages: {
        linesChecked: string;
        wholePageReason: string;
        flags: { countsFrom: unknown }[];
        warnings: string[];
      }[];
    };
    expect(parsed.scope).toBe("file");
    const [page] = parsed.pages;
    expect(page?.linesChecked).toBe("whole-page");
    expect(page?.wholePageReason).toBe("no-head");
    expect(page?.flags[0]?.countsFrom).toEqual({
      kind: "repo",
      reason: "no-doc-type",
    });
    expect(page?.warnings).toEqual([
      "Whole page checked: your branch has no commits yet.",
    ]);
  });

  it("renders a not-checked run", () => {
    const output = renderCheckJson(
      run({
        kind: "not-checked",
        reason: {
          kind: "skipped",
          analysis: {
            kind: "skipped",
            syntax: "mdx",
            reason: "invalid-mdx",
            message: "Bad tag",
            line: 3,
            column: 1,
          },
        },
      }),
      { tulisVersion: "1.2.3" },
    );
    expect(JSON.parse(output)).toEqual({
      schemaVersion: 1,
      tulisVersion: "1.2.3",
      prodRef: "origin/main",
      prodCommit: "0123456789abcdef0123456789abcdef01234567",
      base: null,
      scope: "changed",
      failOn: "none",
      failed: false,
      warnings: [],
      pages: [
        {
          file: "docs/guides/sso.md",
          checked: false,
          notChecked: {
            reason: "skipped",
            message: "Not checked: MDX error on line 3 (Bad tag).",
          },
          warnings: [],
          flags: [],
          noClearConvention: [],
          docType: null,
          totals: { flags: 0, strong: 0, hint: 0, fixable: 0 },
        },
      ],
      command: "check",
      elapsedMs: 0,
      prodBranch: "main",
      docsCompared: 0,
      totals: {
        pages: 1,
        pagesChecked: 0,
        flags: 0,
        strong: 0,
        hint: 0,
        fixable: 0,
      },
    });
    expect(output).not.toContain("linesChecked");
    expect(output).not.toContain("wholePageReason");
  });

  it("names the other not-checked reasons", () => {
    const reasonOf = (reason: NotCheckedReason): unknown =>
      (
        render(run({ kind: "not-checked", reason })) as {
          pages: { notChecked: { reason: string } }[];
        }
      ).pages[0]?.notChecked.reason;
    expect(reasonOf({ kind: "not-markdown" })).toBe("not-markdown");
    expect(reasonOf({ kind: "not-in-docs-set" })).toBe("not-in-docs-set");
    expect(reasonOf({ kind: "too-large", size: 5, limit: 4 })).toBe(
      "too-large",
    );
  });

  it("keeps __proto__ and constructor as ordinary count keys", () => {
    const parsedText = renderCheckJson(
      run(
        checked({
          flags: [
            flag({
              dimension: "term.thing",
              found: "__proto__",
              winner: "constructor",
              line: 1,
              values: [value("constructor", 5), value("__proto__", 2)],
              docs: 7,
              scope: DOC_TYPE_SCOPE,
            }),
          ],
        }),
      ),
      { tulisVersion: "1.2.3" },
    );
    expect(parsedText).toContain('"__proto__": 2');
    expect(parsedText).toContain('"constructor": 5');
    const parsed = JSON.parse(parsedText) as {
      pages: { flags: { counts: Record<string, number> }[] }[];
    };
    const counts = parsed.pages[0]?.flags[0]?.counts ?? {};
    expect(Object.keys(counts)).toEqual(["constructor", "__proto__"]);
    expect(Object.getOwnPropertyNames(counts)).toContain("__proto__");
  });
});

const COMMON_TEMPLATE = "To begin, {LOG_IN} to the {PRODUCT} portal.";

function rewriteFlag(
  options: {
    readonly line?: number;
    readonly column?: number;
    readonly docs?: number;
    readonly text?: string;
    readonly rewrite?: string;
    readonly templateText?: string;
    readonly evidence?: readonly EvidenceLine[];
    readonly confidence?: Confidence;
  } = {},
): ReportedFlag {
  const line = options.line ?? 12;
  const column = options.column ?? 1;
  const match: NearMatch = {
    hash: "a".repeat(64),
    text: options.templateText ?? COMMON_TEMPLATE,
    uses: 45,
    docs: options.docs ?? 40,
    addedWords: 0,
    reordered: true,
    wordEdits: 2,
  };
  return {
    kind: "rewrite",
    rewrite: {
      range: { start: 100, end: 140 },
      line,
      text: options.text ?? "login to the SAP portal to begin",
      rewrite: options.rewrite ?? "To begin, log in to the SAP portal.",
      match,
      confidence: options.confidence ?? HINT,
    },
    range: {
      start: { line, column },
      end: { line, column: column + 32 },
    },
    evidence: options.evidence ?? [],
  };
}

const OKTA_EXAMPLE: EvidenceLine = {
  file: "docs/admin/okta.md",
  line: 8,
  text: "To begin, log in to the Okta portal.",
};

describe("renderCheckText for a rewrite", () => {
  const text = (flags: readonly ReportedFlag[]): string =>
    renderCheckText(run(checked({ flags })));

  it("prints a rewrite with no examples", () => {
    expect(text([rewriteFlag()])).toBe(
      [
        "docs/guides/sso.md",
        "1 flag: 1 hint. Changed lines checked.",
        "",
        "  Line 12   Common sentence pattern  Hint  template.rewrite",
        "    You wrote    login to the SAP portal to begin",
        "    Suggestion   To begin, log in to the SAP portal.",
        "    Used in      40 docs",
        "",
      ].join("\n"),
    );
  });

  it("prints one example", () => {
    const output = text([rewriteFlag({ evidence: [OKTA_EXAMPLE] })]);
    expect(output).toContain(
      '    Examples     docs/admin/okta.md:8  "To begin, log in to the Okta portal."\n',
    );
  });

  it("prints five examples in the given order", () => {
    const evidence = [1, 2, 3, 4, 5].map((n): EvidenceLine => ({
      file: `docs/d${String(n)}.md`,
      line: n,
      text: `Example ${String(n)}.`,
    }));
    const lines = text([rewriteFlag({ evidence })]).split("\n");
    expect(lines.slice(-6, -1)).toEqual(
      evidence.map(
        (e, i) =>
          `${i === 0 ? "    Examples     " : " ".repeat(17)}${e.file}:${String(e.line)}  "${e.text}"`,
      ),
    );
  });

  it("says 1 doc, for exactly one doc", () => {
    expect(text([rewriteFlag({ docs: 1 })])).toContain(
      "    Used in      1 doc\n",
    );
    expect(text([rewriteFlag({ docs: 2 })])).toContain(
      "    Used in      2 docs\n",
    );
  });

  it("lists a rewrite with the other flags, in the order given", () => {
    const output = text([signInFlag(), rewriteFlag({ line: 52 })]);
    const first = output.indexOf("  Line 40   Wording: Sign in");
    const second = output.indexOf("  Line 52   Common sentence pattern");
    expect(first).toBeGreaterThan(0);
    expect(second).toBeGreaterThan(first);
    expect(output).toContain("2 flags: 2 hints.");
  });
});

describe("orderReportedFlags", () => {
  const titles = (flags: readonly ReportedFlag[]): string[] =>
    flags.map((f) =>
      f.kind === "rewrite"
        ? `rewrite ${String(f.range.start.line)}`
        : f.flag.observation.dimension,
    );

  it("sorts by line, then column", () => {
    const early = rewriteFlag({ line: 3 });
    const lateSameLine = rewriteFlag({ line: 40, column: 20 });
    const earlySameLine = rewriteFlag({ line: 40, column: 2 });
    expect(
      titles(
        orderReportedFlags([signInFlag(), lateSameLine, early, earlySameLine]),
      ),
    ).toEqual(["rewrite 3", "rewrite 40", "term.sign-in", "rewrite 40"]);
  });

  it("puts a word-choice flag before the rewrite that starts at the same place", () => {
    const rewrite = rewriteFlag({ line: 40, column: 9 });
    const word = signInFlag();
    expect(titles(orderReportedFlags([rewrite, word]))).toEqual([
      "term.sign-in",
      "rewrite 40",
    ]);
    expect(titles(orderReportedFlags([word, rewrite]))).toEqual([
      "term.sign-in",
      "rewrite 40",
    ]);
  });

  it("keeps the given order for equal positions of the same kind and does not change the input", () => {
    const flags = [rewriteFlag({ line: 5 }), rewriteFlag({ line: 5, docs: 7 })];
    const ordered = orderReportedFlags(flags);
    expect(ordered).toEqual(flags);
    expect(ordered).not.toBe(flags);
  });
});

describe("renderCheckJson for a rewrite", () => {
  const render = (
    flags: readonly ReportedFlag[],
  ): { flags: unknown[] } | undefined =>
    (
      JSON.parse(
        renderCheckJson(run(checked({ flags })), { tulisVersion: "1.2.3" }),
      ) as { pages: { flags: unknown[] }[] }
    ).pages[0];

  it("gives the fields of a rewrite", () => {
    expect(render([rewriteFlag({ evidence: [OKTA_EXAMPLE] })])?.flags).toEqual([
      {
        file: "docs/guides/sso.md",
        range: {
          start: { line: 12, col: 1 },
          end: { line: 12, col: 33 },
        },
        checkId: "template.rewrite",
        name: "Common sentence pattern",
        found: "login to the SAP portal to begin",
        expected: "To begin, log in to the SAP portal.",
        teamChoice: null,
        confidence: 0.5,
        level: "hint",
        dismissals: 0,
        suggestion: "To begin, log in to the SAP portal.",
        counts: { [COMMON_TEMPLATE]: 40 },
        countsFrom: { kind: "repo" },
        evidence: [OKTA_EXAMPLE],
        foundText: "login to the SAP portal to begin",
        expectedText: "To begin, log in to the SAP portal.",
        fixable: false,
        historyFix: null,
      },
    ]);
  });

  it("keeps the key order of the existing flags, with suggestion after expected", () => {
    const [entry] = render([rewriteFlag()])?.flags ?? [];
    expect(Object.keys(entry as object)).toEqual([
      "file",
      "range",
      "checkId",
      "name",
      "found",
      "expected",
      "teamChoice",
      "confidence",
      "level",
      "dismissals",
      "suggestion",
      "counts",
      "countsFrom",
      "evidence",
      "foundText",
      "expectedText",
      "fixable",
      "historyFix",
    ]);
  });

  it("adds the suggestion of a word-choice flag, and leaves it out when there is none", () => {
    const plain = signInFlag();
    if (plain.kind !== "check") {
      throw new Error("expected a check flag");
    }
    const suggested: ReportedFlag = {
      ...plain,
      flag: { ...plain.flag, suggestion: "log in" },
    };
    const [withSuggestion, without] = render([suggested, plain])?.flags ?? [];
    expect(withSuggestion).toMatchObject({ suggestion: "log in" });
    expect(without).not.toHaveProperty("suggestion");
  });
});

describe("how sure in the output", () => {
  const strong: Confidence = {
    score: 0.876,
    level: "strong",
    inputs: [],
    historyFix: { from: "login", to: "log in", commits: 4 },
  };

  function signIn(confidence: Confidence): ReportedFlag {
    return flag({
      dimension: "term.sign-in",
      found: "login",
      winner: "log in",
      line: 40,
      values: [value("log in", 34), value("login", 6)],
      docs: 40,
      scope: DOC_TYPE_SCOPE,
      confidence,
    });
  }

  const textOf = (confidence: Confidence): string =>
    renderCheckText(
      run(
        checked({ flags: [{ ...signIn(confidence), evidence: TWO_EXAMPLES }] }),
      ),
    );

  it("gives foundText and expectedText as people read them", () => {
    const result = run(
      checked({
        flags: [
          flag({
            dimension: "heading.case.h2plus",
            found: "title",
            winner: "sentence",
            line: 9,
            values: [value("sentence", 12), value("title", 1)],
            docs: 13,
            scope: DOC_TYPE_SCOPE,
          }),
        ],
      }),
    );
    expect(
      flagsOf(renderCheckJson(result, { tulisVersion: "1" })),
    ).toMatchObject([
      {
        found: "title",
        expected: "sentence",
        foundText: "Title case",
        expectedText: "Sentence case",
      },
    ]);
  });

  it("gives historyFix and fixable in JSON, or null and false", () => {
    const changed = signIn(strong);
    const plain = signIn(HINT);
    if (changed.kind !== "check") {
      throw new Error("expected a check flag");
    }
    const value = run(checked({ flags: [changed, plain] }));
    const json = renderReportJson(
      { run: value, pages: [value], failOn: "none", failed: false },
      {
        tulisVersion: "1",
        elapsedMs: 7,
        docsCompared: 143,
        fixable: new Set([changed.flag]),
      },
    );
    expect(JSON.parse(json)).toMatchObject({
      elapsedMs: 7,
      docsCompared: 143,
      totals: { flags: 2, strong: 1, hint: 1, fixable: 1 },
      pages: [
        {
          totals: { flags: 2, strong: 1, hint: 1, fixable: 1 },
          flags: [
            {
              fixable: true,
              historyFix: { from: "login", to: "log in", commits: 4 },
            },
            { fixable: false, historyFix: null },
          ],
        },
      ],
    });
  });

  it("shows the edit and the dismissals between the counts and the examples", () => {
    const lines = textOf({ ...strong, dismissals: 2 }).split("\n");
    expect(lines[3]).toBe("  Line 40   Wording: Sign in  Strong  term.sign-in");
    expect(lines.slice(6, 9)).toEqual([
      '    Used in      34 of 40 "guides" docs',
      '    Editors      changed "login" to "log in" in 4 commits',
      "    Dismissed    2 times",
    ]);
    expect(lines[9]).toContain("    Examples     ");
    expect(textOf({ ...strong, dismissals: 1 })).toContain(
      "    Dismissed    1 time\n",
    );
  });

  it("leaves out the edit and the dismissals when there are none", () => {
    for (const confidence of [HINT, { ...HINT, dismissals: 0 }]) {
      const text = textOf(confidence);
      expect(text).not.toContain("Editors");
      expect(text).not.toContain("Dismissed");
    }
  });

  it("shows the edit and the dismissals of a rewrite too", () => {
    const text = renderCheckText(
      run(
        checked({
          flags: [rewriteFlag({ confidence: { ...strong, dismissals: 3 } })],
        }),
      ),
    );
    expect(text).toContain("  Strong  template.rewrite\n");
    expect(text).toContain('    Editors      changed "login" to "log in"');
    expect(text).toContain("    Dismissed    3 times\n");
  });

  it("puts the score rounded to 2 decimals and the level after expected, for both kinds", () => {
    const json = renderCheckJson(
      run(checked({ flags: [signIn(strong), rewriteFlag()] })),
      { tulisVersion: "1.2.3" },
    );
    const [word, rewrite] = flagsOf(json);
    expect(word?.["confidence"]).toBe(0.88);
    expect(word?.["level"]).toBe("strong");
    expect(rewrite?.["confidence"]).toBe(0.5);
    expect(rewrite?.["level"]).toBe("hint");
    for (const entry of [word, rewrite]) {
      const keys = Object.keys(entry ?? {});
      const at = keys.indexOf("expected");
      expect(keys.slice(at, at + 5)).toEqual([
        "expected",
        "teamChoice",
        "confidence",
        "level",
        "dismissals",
      ]);
    }
  });

  it("gives the team's dismissals right after the level, 0 when absent", () => {
    const dismissed: Confidence = { ...strong, dismissals: 3 };
    const json = renderCheckJson(
      run(
        checked({
          flags: [
            signIn(dismissed),
            signIn(strong),
            rewriteFlag({ confidence: dismissed }),
          ],
        }),
      ),
      { tulisVersion: "1.2.3" },
    );
    const flags = flagsOf(json);
    expect(flags.map((flag) => flag["dismissals"])).toEqual([3, 0, 3]);
    for (const entry of flags) {
      const keys = Object.keys(entry);
      expect(keys[keys.indexOf("level") + 1]).toBe("dismissals");
    }
  });

  it("keeps the schema version at 1", () => {
    const json = renderCheckJson(run(checked({ flags: [signIn(strong)] })), {
      tulisVersion: "1.2.3",
    });
    expect((JSON.parse(json) as { schemaVersion: number }).schemaVersion).toBe(
      1,
    );
  });
});

describe("a term the team chose", () => {
  const STRONG: Confidence = { score: 1, level: "strong", inputs: [] };

  function chosenFlag(evidence: readonly EvidenceLine[] = []): ReportedFlag {
    const reported = signInFlag(
      { kind: "repo", reason: "too-few-docs-in-doc-type" },
      evidence,
    );
    if (reported.kind !== "check") throw new Error("expected a check flag");
    return {
      ...reported,
      flag: {
        ...reported.flag,
        verdict: { ...reported.flag.verdict, teamChoice: "log in" },
        confidence: STRONG,
      },
    };
  }

  const textOf = (flags: readonly ReportedFlag[]): string =>
    renderCheckText(run(checked({ flags })));

  it("says the team chose it, with no counts", () => {
    const text = textOf([chosenFlag()]);
    expect(
      text.endsWith(
        [
          '    You wrote    "login"',
          '    House style  "log in", chosen by your team',
          "",
        ].join("\n"),
      ),
    ).toBe(true);
    expect(text).not.toContain("Used in");
    expect(text).not.toContain("all doc types");
  });

  it("paints only the term on a terminal", () => {
    const style = styleFor({ write: () => true, isTTY: true }, {});
    expect(
      renderCheckText(run(checked({ flags: [chosenFlag()] })), style),
    ).toContain(`${style.accent('"log in"')}, chosen by your team\n`);
  });

  it("shows examples of the chosen term as usual", () => {
    const text = textOf([chosenFlag(TWO_EXAMPLES)]);
    expect(text).toContain("    Examples     ");
    expect(text).toContain("docs/admin/users.md:8  ");
  });

  it("gives the term in JSON after expected, and null otherwise", () => {
    const json = renderCheckJson(
      run(checked({ flags: [chosenFlag(), signInFlag()] })),
      { tulisVersion: "1" },
    );
    expect(json).toMatch(/"expected": "log in",\s+"teamChoice": "log in",/);
    expect(json).toMatch(/"expected": "log in",\s+"teamChoice": null,/);
    expect(json).toContain('"login": 6');
  });
});
