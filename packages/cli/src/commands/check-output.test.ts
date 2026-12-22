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
import { describe, expect, it } from "vitest";
import {
  checkWarningLines,
  renderCheckJson as renderReportJson,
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
    options,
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
    prodDocs: 120,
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

const SEP = "-".repeat(60);

describe("renderCheckText", () => {
  it("prints the full output for two flags and a not-judged check", () => {
    const stepFlag = flag({
      dimension: "procedure.step-end-punct",
      found: "none",
      winner: "period",
      line: 52,
      values: [value("period", 210), value("none", 50)],
      docs: 260,
      scope: DOC_TYPE_SCOPE,
      evidence: [
        { file: "docs/guides/backup.md", line: 30, text: "Select Save." },
      ],
    });
    const text = renderCheckText(
      run(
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
      ),
    );
    expect(text).toBe(
      [
        "Tulis checked docs/guides/sso.md against 120 docs on origin/main.",
        "It looked only at the lines you changed, and found 2 places that differ from your house style.",
        "",
        SEP,
        "1. Line 40: Wording: Sign in",
        '   You wrote:    "login"',
        '   House style:  "log in"',
        "   How sure:     Hint",
        '   Why:          Used in 34 of the 40 "guides" docs where this comes up.',
        "   Examples from your docs:",
        '     docs/guides/install.md, line 12: "Log in to the admin portal."',
        '     docs/admin/users.md, line 8: "Log in as an administrator."',
        "   Check name: term.sign-in",
        "",
        "2. Line 52: Step end punctuation",
        "   You wrote:    No punctuation",
        "   House style:  Period",
        "   How sure:     Hint",
        '   Why:          Used in 210 of the 260 "guides" docs where this comes up.',
        "   Examples from your docs:",
        '     docs/guides/backup.md, line 30: "Select Save."',
        "   Check name: procedure.step-end-punct",
        SEP,
        "",
        "Not judged, because your docs are split:",
        "   Lower heading case, line 12: 12 docs use Sentence case, 10 use Title case.",
        "",
      ].join("\n"),
    );
  });

  it("prints just two lines when there is nothing to report", () => {
    expect(renderCheckText(run(checked()))).toBe(
      "Tulis checked docs/guides/sso.md against 120 docs on origin/main.\nIt looked only at the lines you changed, and found nothing that differs from your house style.\n",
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
      "Tulis checked docs/guides/sso.md against 120 docs on origin/main.",
      "It looked only at the lines you changed, and found nothing that differs from your house style.",
      "",
      "Not judged, because your docs are split:",
      "   Lower heading case, line 3: 1 doc uses Sentence case, 1 uses Title case.",
      "",
    ]);
  });

  it("words each scope sentence and the singular count", () => {
    const one = [signInFlag()];
    const sentence = (linesChecked: LinesChecked, flags = one): string =>
      renderCheckText(run(checked({ linesChecked, flags }))).split("\n")[1] ??
      "";
    expect(sentence({ kind: "changed" })).toBe(
      "It looked only at the lines you changed, and found 1 place that differs from your house style.",
    );
    expect(sentence({ kind: "new-file" })).toBe(
      "This is a new page, so it looked at the whole page, and found 1 place that differs from your house style.",
    );
    expect(sentence({ kind: "whole-page" }, [])).toBe(
      "It looked at the whole page, and found nothing that differs from your house style.",
    );
    expect(
      sentence({ kind: "whole-page-fallback", reason: "no-head" }, [
        signInFlag(),
        signInFlag(),
      ]),
    ).toBe(
      "It couldn't tell which lines you changed, so it looked at the whole page, and found 2 places that differ from your house style.",
    );
  });

  it("omits the examples block when there is no evidence", () => {
    const text = renderCheckText(run(checked({ flags: [signInFlag()] })));
    expect(text).not.toContain("Examples from your docs");
    expect(text).toContain("   Check name: term.sign-in\n");
  });

  it("explains the counts for each kind of scope", () => {
    const why = (scope: CountsScope, docType: string | undefined): string[] =>
      renderCheckText(run(checked({ flags: [signInFlag(scope)], docType })))
        .split("\n")
        .filter((line) => line.includes("Why:") || line.startsWith("      "));
    expect(why({ kind: "repo", reason: "no-doc-type" }, "guides")).toEqual([
      "   Why:          Used in 34 of the 40 docs where this comes up.",
    ]);
    expect(
      why({ kind: "repo", reason: "doc-type-not-in-prod" }, "guides"),
    ).toEqual([
      "   Why:          Used in 34 of the 40 docs where this comes up.",
      '                 (There are no "guides" docs on main yet, so Tulis used all your docs.)',
    ]);
    expect(
      why({ kind: "repo", reason: "too-few-docs-in-doc-type" }, "guides"),
    ).toEqual([
      "   Why:          Used in 34 of the 40 docs where this comes up.",
      '                 (Too few "guides" docs show this, so Tulis used all your docs.)',
    ]);
    expect(
      why({ kind: "repo", reason: "doc-type-not-in-prod" }, undefined),
    ).toEqual([
      "   Why:          Used in 34 of the 40 docs where this comes up.",
    ]);
  });

  it("uses doc, not docs, when the count is 1", () => {
    const text = renderCheckText(
      run(checked({ flags: [signInFlag(DOC_TYPE_SCOPE, undefined, 1, 1)] })),
    );
    expect(text).toContain(
      '   Why:          Used in 1 of the 1 "guides" doc where this comes up.',
    );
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
    expect(repo).toContain(
      "   Why:          Used in 1 of the 1 doc where this comes up.",
    );
  });

  it("says 1 doc on the intro line", () => {
    expect(renderCheckText(run(checked(), { prodDocs: 1 }))).toContain(
      "against 1 doc on origin/main.",
    );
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
    expect(text).toContain(
      `     a.md, line 1: "${"a".repeat(96)}${emoji}..."\n`,
    );
    expect(text).toContain(`     b.md, line 2: "${exact}"\n`);
    // Cut after 97 characters: the emoji is character 98, so it is dropped whole.
    expect(text).toContain(`     c.md, line 3: "${"a".repeat(97)}..."\n`);
    expect(text).not.toContain("\ud83d...");
  });

  it("aligns labels for a quoted and a named value", () => {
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
    expect(text).toContain("   You wrote:    All ones (1. 1. 1.)\n");
    expect(text).toContain("   House style:  Sequential (1. 2. 3.)\n");
  });

  it("lists the not-judged checks: two values, three values, many lines", () => {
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
              [12, 30, 41],
              2,
            ),
            undecided(
              "heading.end-punct",
              [value("none", 5), value("colon", 4), value("period", 3)],
              [1, 2, 3, 4, 5],
              1,
            ),
            undecided(
              "ui.format",
              [value("bold", 5), value("quotes", 4)],
              [1, 2, 3, 4, 5, 6, 7],
            ),
          ],
        }),
      ),
    );
    const block = text.split("\n").slice(4, -1);
    expect(block).toEqual([
      "   Page title case, lines 1 and 2: 1 doc uses Title case, 1 uses Sentence case.",
      '   Wording: Sign in, lines 12 and 30: 5 docs use "log in", 4 use "login", plus 1 other style.',
      '   Wording: Email, lines 12, 30 and 41: 5 docs use "email", 4 use "e-mail", plus 3 other styles.',
      "   Heading end punctuation, lines 1, 2, 3, 4 and 5: 5 docs use No punctuation, 4 use Colon, plus 2 other styles.",
      "   UI label format, lines 1, 2, 3, 4, 5 and 2 more: 5 docs use Bold, 4 use Quotes.",
    ]);
  });
});

describe("renderCheckText for pages that were not checked", () => {
  const text = (reason: NotCheckedReason): string =>
    renderCheckText(run({ kind: "not-checked", reason }));
  const skipped = (
    reason:
      | "invalid-mdx"
      | "too-deep"
      | "non-english"
      | "preparation-error"
      | "time-limit",
    line?: number,
    message?: string,
  ): NotCheckedReason => ({
    kind: "skipped",
    analysis: {
      kind: "skipped",
      syntax: "markdown",
      reason,
      message,
      line,
      column: undefined,
    },
  });

  it("words each reason", () => {
    expect(text({ kind: "not-markdown" })).toBe(
      "Tulis only checks Markdown pages (.md and .mdx files), so it didn't check docs/guides/sso.md.\n",
    );
    expect(text({ kind: "not-in-docs-set" })).toBe(
      "docs/guides/sso.md isn't part of your docs set, so Tulis didn't check it. The include and exclude settings in .tulis/config.yaml decide which files are part of it.\n",
    );
    expect(text({ kind: "too-large", size: 2_500_000, limit: 1_048_576 })).toBe(
      "docs/guides/sso.md is 2.4 MB, over the 1 MB limit for one page, so Tulis didn't check it. You can raise the limit with maxFileSize in .tulis/config.yaml.\n",
    );
    expect(text(skipped("non-english"))).toBe(
      "docs/guides/sso.md doesn't look like it's written in English, so Tulis didn't check it.\n",
    );
    expect(text(skipped("too-deep"))).toBe(
      "docs/guides/sso.md has Markdown nested too deeply to read safely, so Tulis didn't check it.\n",
    );
    expect(text(skipped("preparation-error"))).toBe(
      "Tulis couldn't read docs/guides/sso.md, so it didn't check it.\n",
    );
    expect(text(skipped("time-limit"))).toBe(
      "docs/guides/sso.md took too long to read, so Tulis didn't check it.\n",
    );
  });

  it("words an MDX error with and without a line and message", () => {
    expect(text(skipped("invalid-mdx", 7, "Unexpected end of file"))).toBe(
      "Tulis couldn't read docs/guides/sso.md because of an MDX error on line 7, so it didn't check it.\nThe MDX reader said: Unexpected end of file\n",
    );
    expect(text(skipped("invalid-mdx"))).toBe(
      "Tulis couldn't read docs/guides/sso.md because of an MDX error, so it didn't check it.\n",
    );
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
      "Your branch has no commits yet, so Tulis checked the whole page.",
    ]);
    expect(fallback("no-merge-base")).toEqual([
      "Tulis couldn't find where your branch split off from main, so it checked the whole page. This can happen in a shallow clone.",
    ]);
    expect(fallback("base-not-a-file")).toEqual([
      "Where your branch split off from main, docs/guides/sso.md wasn't a normal file, so Tulis checked the whole page.",
    ]);
    expect(fallback("base-too-large")).toEqual([
      "The version of docs/guides/sso.md where your branch split off from main is over the size limit, so Tulis checked the whole page.",
    ]);
    expect(fallback("base-missing-object")).toEqual([
      "This clone doesn't have the version of docs/guides/sso.md where your branch split off from main, so Tulis checked the whole page. A partial clone may not have downloaded it.",
    ]);
    expect(fallback("too-many-changes")).toEqual([
      "docs/guides/sso.md changed in too many places to compare line by line, so Tulis checked the whole page.",
    ]);
  });

  it("words the prod copy and cache warnings", () => {
    const base =
      "Tulis couldn't read the main version of docs/guides/sso.md again, so that version still counts toward your house style.";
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
      `${base} This clone doesn't have it.`,
      `${base} It's over the size limit.`,
      `${base} Tulis skipped it when reading it.`,
      "Tulis couldn't read 1 doc from its cache, so some examples may be missing. Running tulis index may fix this.",
      "Tulis couldn't read 1,234 docs from its cache, so some examples may be missing. Running tulis index may fix this.",
      "...and 1 more problem with ignore comments on this page.",
      "...and 5 more problems with ignore comments on this page.",
    ]);
  });

  it("words each ignore comment problem", () => {
    const codes = [
      "unknown-form",
      "bad-check-id",
      "too-many-checks",
      "end-with-checks",
      "too-long",
      "inline-comment",
      "not-alone",
      "nothing-to-ignore",
      "unclosed-start",
      "stray-end",
    ] as const;
    expect(
      lines(
        codes.map((code) => ({
          kind: "ignore-comment",
          warning: { code, line: 9, column: 1 },
        })),
      ),
    ).toEqual([
      "Line 9: Tulis doesn't recognise this ignore comment, so it has no effect. Use tulis-ignore, tulis-ignore-start or tulis-ignore-end.",
      "Line 9: this ignore comment names a check in the wrong form, so it has no effect. Check names look like term.sign-in.",
      "Line 9: this ignore comment names more than 10 checks, so it has no effect.",
      "Line 9: tulis-ignore-end can't name checks, so it has no effect.",
      "Line 9: this ignore comment is too long, so it has no effect.",
      "Line 9: an ignore comment needs a line of its own, so this one has no effect.",
      "Line 9: an ignore comment needs a line of its own, with nothing else next to it, so this one has no effect.",
      "Line 9: this ignore comment has nothing after it to ignore.",
      "Line 9: tulis-ignore-start has no tulis-ignore-end after it, so Tulis ignores the rest of the page.",
      "Line 9: tulis-ignore-end has no tulis-ignore-start before it, so it has no effect.",
    ]);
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
      "Your branch has no commits yet, so Tulis checked the whole page.",
      "Tulis couldn't read 1 doc from its cache, so some examples may be missing. Running tulis index may fix this.",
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
            "Tulis couldn't read 1 doc from its cache, so some examples may be missing. Running tulis index may fix this.",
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
            },
          ],
          noClearConvention: [
            {
              checkId: "heading.case.h2plus",
              name: "Lower heading case",
              lines: [12, 30],
              counts: { sentence: 12, title: 10 },
            },
          ],
        },
      ],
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
      "Your branch has no commits yet, so Tulis checked the whole page.",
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
            message:
              "Tulis couldn't read docs/guides/sso.md because of an MDX error on line 3, so it didn't check it. The MDX reader said: Bad tag",
          },
          warnings: [],
          flags: [],
          noClearConvention: [],
        },
      ],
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
        "Tulis checked docs/guides/sso.md against 120 docs on origin/main.",
        "It looked only at the lines you changed, and found 1 place that differs from your house style.",
        "",
        SEP,
        "1. Line 12: Common sentence pattern",
        "   You wrote:    login to the SAP portal to begin",
        "   Suggestion:   To begin, log in to the SAP portal.",
        "   How sure:     Hint",
        "   Why:          40 of your docs write this kind of sentence this way.",
        "   Check name: template.rewrite",
        SEP,
        "",
      ].join("\n"),
    );
  });

  it("prints one example", () => {
    const output = text([rewriteFlag({ evidence: [OKTA_EXAMPLE] })]);
    expect(output).toContain(
      [
        "   Examples from your docs:",
        '     docs/admin/okta.md, line 8: "To begin, log in to the Okta portal."',
        "   Check name: template.rewrite",
      ].join("\n"),
    );
  });

  it("prints five examples in the given order", () => {
    const evidence = [1, 2, 3, 4, 5].map((n): EvidenceLine => ({
      file: `docs/d${String(n)}.md`,
      line: n,
      text: `Example ${String(n)}.`,
    }));
    const lines = text([rewriteFlag({ evidence })]).split("\n");
    const heading = lines.indexOf("   Examples from your docs:");
    expect(lines.slice(heading + 1, heading + 6)).toEqual(
      evidence.map(
        (e) => `     ${e.file}, line ${String(e.line)}: "${e.text}"`,
      ),
    );
    expect(lines[heading + 6]).toBe("   Check name: template.rewrite");
  });

  it("says 1 of your docs writes, for exactly one doc", () => {
    expect(text([rewriteFlag({ docs: 1 })])).toContain(
      "   Why:          1 of your docs writes this kind of sentence this way.",
    );
    expect(text([rewriteFlag({ docs: 2 })])).toContain(
      "   Why:          2 of your docs write this kind of sentence this way.",
    );
  });

  it("numbers a rewrite with the Layer 1 flags, in the order given", () => {
    const output = text([signInFlag(), rewriteFlag({ line: 52 })]);
    expect(output).toContain("1. Line 40: Wording: Sign in");
    expect(output).toContain("2. Line 52: Common sentence pattern");
    expect(output).toContain("found 2 places that differ");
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

  it("shows the level and the edit right before the first Why line", () => {
    const lines = renderCheckText(
      run(checked({ flags: [signIn(strong)] })),
    ).split("\n");
    const how = lines.indexOf(
      '   How sure:     Strong. Editors changed "login" to "log in" in 4 commits.',
    );
    expect(how).toBeGreaterThan(0);
    expect(lines[how - 1]).toBe('   House style:  "log in"');
    expect(lines[how + 1]?.startsWith("   Why:")).toBe(true);
  });

  it("shows Hint for a hint, and the level of a rewrite", () => {
    const text = renderCheckText(
      run(
        checked({
          flags: [
            signIn({ score: 0.4, level: "hint", inputs: [] }),
            rewriteFlag({
              confidence: { score: 0.9, level: "strong", inputs: [] },
            }),
          ],
        }),
      ),
    );
    expect(text).toContain(
      '   House style:  "log in"\n   How sure:     Hint\n',
    );
    expect(text).toContain(
      "   Suggestion:   To begin, log in to the SAP portal.\n   How sure:     Strong\n   Why:",
    );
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

  it("says why in one line and leaves out the examples when there are none", () => {
    const text = textOf([chosenFlag()]);
    expect(text).toContain(
      [
        '   House style:  "log in"',
        "   How sure:     Strong",
        "   Why:          Your team chose this term.",
        "   Check name: term.sign-in",
      ].join("\n"),
    );
    expect(text).not.toContain("Used in");
    expect(text).not.toContain("Too few");
  });

  it("shows examples of the chosen term as usual", () => {
    const text = textOf([chosenFlag(TWO_EXAMPLES)]);
    expect(text).toContain("Examples from your docs");
    expect(text).toContain("docs/admin/users.md, line 8");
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
