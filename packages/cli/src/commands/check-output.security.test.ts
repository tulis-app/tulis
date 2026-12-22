import type { Observation, ReportDimension, ReportValue } from "@tulis/pena";
import { describe, expect, it } from "vitest";
import { errorMessage } from "../error-message.js";
import {
  checkWarningLines,
  renderCheckJson as renderReportJson,
  renderCheckText,
} from "./check-output.js";
import {
  CheckFileError,
  type CheckFileProblem,
  type CheckResult,
  type CheckRun,
  type ReportedFlag,
} from "./check-result.js";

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

const ESC = String.fromCodePoint(0x1b);
const BIDI = String.fromCodePoint(0x202e);
const C1 = String.fromCodePoint(0x85);
const NEWLINE = String.fromCodePoint(0x0a);

/** Text with an escape sequence, a bidi control and a C1 control inside. */
function hostile(label: string): string {
  return `${label}${ESC}[31m${BIDI}${C1}end`;
}

/** The unsafe characters left in a text: controls (not line breaks), C1 and bidi. */
function unsafeCharacters(text: string): string[] {
  const found: string[] = [];
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    const unsafe =
      (code <= 0x1f && code !== 0x0a) ||
      (code >= 0x7f && code <= 0x9f) ||
      code === 0x061c ||
      code === 0x200e ||
      code === 0x200f ||
      (code >= 0x202a && code <= 0x202e) ||
      (code >= 0x2066 && code <= 0x2069);
    if (unsafe) {
      found.push(`U+${code.toString(16).padStart(4, "0")}`);
    }
  }
  return found;
}

function reportValue(name: string, docs: number): ReportValue {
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
): ReportDimension {
  return {
    dimension,
    status: winner === undefined ? "no-clear-convention" : "convention",
    winner,
    totalObservations: 10,
    docs: 10,
    values,
    otherValues: 0,
    otherObservations: 0,
  };
}

function observation(dimension: string, value: string): Observation {
  return { dimension, value, range: { start: 0, end: 1 }, line: 4, text: "x" };
}

/** A checked run with hostile text in every field that came from the repo. */
function hostileRun(): CheckRun {
  const dimension = hostile("term.");
  const flag: ReportedFlag = {
    kind: "check",
    flag: {
      observation: observation(dimension, hostile("found")),
      winner: hostile("winner"),
      verdict: {
        dimension,
        scope: { kind: "doc-type", docType: hostile("type") },
        decision: decision(dimension, hostile("winner"), [
          reportValue(hostile("winner"), 8),
          reportValue(hostile("found"), 2),
        ]),
      },
      confidence: {
        score: 0.9,
        level: "strong",
        inputs: [],
        historyFix: {
          from: hostile("from"),
          to: hostile("winner"),
          commits: 3,
        },
      },
    },
    range: {
      start: { line: 4, column: 1 },
      end: { line: 4, column: 5 },
    },
    evidence: [
      { file: hostile("docs/e"), line: 2, text: hostile("evidence text") },
    ],
  };
  const result: CheckResult = {
    kind: "checked",
    linesChecked: { kind: "changed" },
    docType: hostile("page-type"),
    flags: [flag],
    noClearConvention: [
      {
        verdict: {
          dimension: hostile("heading."),
          scope: { kind: "repo", reason: "doc-type-not-in-prod" },
          decision: decision(hostile("heading."), undefined, [
            reportValue(hostile("one"), 5),
            reportValue(hostile("two"), 5),
          ]),
        },
        observations: [observation(hostile("heading."), "x")],
      },
    ],
  };
  return {
    file: hostile("docs/page"),
    scopeOption: "changed",
    prodBranch: hostile("main"),
    prodRef: `refs/remotes/origin/${hostile("main")}`,
    prodCommit: "0123456789abcdef0123456789abcdef01234567",
    prodDocs: 3,
    notes: [],
    warnings: [{ kind: "prod-copy-unavailable", problem: "skipped" }],
    result,
  };
}

function withResult(result: CheckResult): CheckRun {
  return { ...hostileRun(), result };
}

describe("tulis check text output is safe for a terminal", () => {
  it("has no unsafe characters when every field is hostile", () => {
    expect(unsafeCharacters(renderCheckText(hostileRun()))).toEqual([]);
  });

  it("makes the file path safe", () => {
    const text = renderCheckText(hostileRun());
    expect(text).toContain("docs/page?[31m??end");
    expect(text).not.toContain(ESC);
  });

  it("makes the found and house style values safe", () => {
    const text = renderCheckText(hostileRun());
    expect(text).toContain('You wrote:    "found?[31m??end"');
    expect(text).toContain('House style:  "winner?[31m??end"');
  });

  it("makes the check ID and name safe", () => {
    const text = renderCheckText(hostileRun());
    expect(text).toContain("Check name: term.?[31m??end");
    expect(text).toContain("Wording: ");
    expect(unsafeCharacters(text)).toEqual([]);
  });

  it("makes the doc type names safe, in the counts and in the fallback note", () => {
    const text = renderCheckText(hostileRun());
    expect(text).toContain('"type?[31m??end" docs');
    const fallback = renderCheckText(
      withResult({
        kind: "checked",
        linesChecked: { kind: "changed" },
        docType: hostile("page-type"),
        flags: [
          {
            ...hostileFlag(),
            flag: {
              ...hostileFlag().flag,
              verdict: {
                ...hostileFlag().flag.verdict,
                scope: { kind: "repo", reason: "too-few-docs-in-doc-type" },
              },
            },
          },
        ],
        noClearConvention: [],
      }),
    );
    expect(fallback).toContain('(Too few "page-type?[31m??end" docs');
    expect(unsafeCharacters(fallback)).toEqual([]);
    const notInProd = renderCheckText(
      withResult({
        kind: "checked",
        linesChecked: { kind: "changed" },
        docType: hostile("page-type"),
        flags: [
          {
            ...hostileFlag(),
            flag: {
              ...hostileFlag().flag,
              verdict: {
                ...hostileFlag().flag.verdict,
                scope: { kind: "repo", reason: "doc-type-not-in-prod" },
              },
            },
          },
        ],
        noClearConvention: [],
      }),
    );
    expect(notInProd).toContain(
      '(There are no "page-type?[31m??end" docs on main?[31m??end yet',
    );
    expect(unsafeCharacters(notInProd)).toEqual([]);
  });

  it("makes evidence text and evidence paths safe", () => {
    const text = renderCheckText(hostileRun());
    expect(text).toContain(
      'docs/e?[31m??end, line 2: "evidence text?[31m??end"',
    );
  });

  it("makes the not-judged values safe", () => {
    const text = renderCheckText(hostileRun());
    expect(text).toContain('"one?[31m??end"');
    expect(text).toContain('"two?[31m??end"');
  });

  it("makes not-checked messages safe, including the MDX reader message", () => {
    const text = renderCheckText(
      withResult({
        kind: "not-checked",
        reason: {
          kind: "skipped",
          analysis: {
            kind: "skipped",
            syntax: "mdx",
            reason: "invalid-mdx",
            message: hostile("reader"),
            line: 1,
            column: 1,
          },
        },
      }),
    );
    expect(text).toContain("The MDX reader said: reader?[31m??end");
    expect(unsafeCharacters(text)).toEqual([]);
  });

  it("makes the warning lines safe", () => {
    const run = hostileRun();
    const lines = checkWarningLines({
      ...run,
      result: {
        kind: "checked",
        linesChecked: { kind: "whole-page-fallback", reason: "no-merge-base" },
        docType: undefined,
        flags: [],
        noClearConvention: [],
      },
    });
    const pageLines = checkWarningLines({
      ...run,
      result: {
        kind: "checked",
        linesChecked: {
          kind: "whole-page-fallback",
          reason: "base-not-a-file",
        },
        docType: undefined,
        flags: [],
        noClearConvention: [],
      },
    });
    expect(pageLines.join(NEWLINE)).toContain("docs/page?[31m??end");
    expect(unsafeCharacters(pageLines.join(NEWLINE))).toEqual([]);
    expect(lines.length).toBe(2);
    expect(lines.join(NEWLINE)).toContain("main?[31m??end");
    expect(unsafeCharacters(lines.join(NEWLINE))).toEqual([]);
  });
});

function hostileFlag(): Extract<ReportedFlag, { kind: "check" }> {
  const result = hostileRun().result;
  if (result.kind !== "checked") {
    throw new Error("expected a checked run");
  }
  const first = result.flags[0];
  if (first?.kind !== "check") {
    throw new Error("expected a check flag");
  }
  return first;
}

describe("tulis check file errors are safe for a terminal", () => {
  const problems: readonly CheckFileProblem[] = [
    "missing",
    "not-a-file",
    "link",
    "outside-repo",
    "bad-name",
  ];

  it.each(problems)("makes the argument safe for %s", (problem) => {
    const message = errorMessage(new CheckFileError(problem, hostile("a/b")));
    expect(message).toContain("a/b?[31m??end");
    expect(unsafeCharacters(message)).toEqual([]);
  });
});

describe("tulis check JSON output", () => {
  it("has no raw control characters and keeps the raw text", () => {
    const output = renderCheckJson(hostileRun(), { tulisVersion: "1.0.0" });
    expect(unsafeCharacters(output).filter((code) => code < "U+0080")).toEqual(
      [],
    );
    const parsed = JSON.parse(output) as {
      pages: {
        file: string;
        flags: { found: string; evidence: { text: string }[] }[];
      }[];
    };
    const [page] = parsed.pages;
    expect(page?.file).toBe(hostile("docs/page"));
    expect(page?.flags[0]?.found).toBe(hostile("found"));
    expect(page?.flags[0]?.evidence[0]?.text).toBe(hostile("evidence text"));
  });
});

/** A rewrite with hostile text in every field that came from the repo. */
function hostileRewriteRun(longText = ""): CheckRun {
  const flag: ReportedFlag = {
    kind: "rewrite",
    rewrite: {
      range: { start: 0, end: 10 },
      line: 6,
      text: hostile(`sentence${longText}`),
      rewrite: hostile(`rewrite${longText}`),
      match: {
        hash: "b".repeat(64),
        text: hostile("{PRODUCT} template"),
        uses: 3,
        docs: 3,
        addedWords: 0,
        reordered: false,
        wordEdits: 1,
      },
      confidence: { score: 0.5, level: "hint", inputs: [] },
    },
    range: { start: { line: 6, column: 1 }, end: { line: 6, column: 9 } },
    evidence: [
      { file: hostile("docs/e"), line: 2, text: hostile("example text") },
    ],
  };
  return withResult({
    kind: "checked",
    linesChecked: { kind: "changed" },
    docType: undefined,
    flags: [flag],
    noClearConvention: [],
  });
}

describe("tulis check rewrite output is safe", () => {
  it("makes every repo string in a rewrite block safe", () => {
    const text = renderCheckText(hostileRewriteRun());
    expect(unsafeCharacters(text)).toEqual([]);
    expect(text).toContain("You wrote:    sentence?[31m??end");
    expect(text).toContain("Suggestion:   rewrite?[31m??end");
    expect(text).toContain("docs/e?[31m??end, line 2");
    expect(text).toContain('"example text?[31m??end"');
    expect(text).not.toContain(ESC);
  });

  it("cuts a very long sentence and rewrite", () => {
    const text = renderCheckText(hostileRewriteRun("x".repeat(5000)));
    expect(text.length).toBeLessThan(3000);
    expect(text).toContain("...");
    expect(unsafeCharacters(text)).toEqual([]);
  });

  it("keeps the raw text in JSON, with no raw control characters", () => {
    const output = renderCheckJson(hostileRewriteRun(), {
      tulisVersion: "1.0.0",
    });
    expect(unsafeCharacters(output).filter((code) => code < "U+0080")).toEqual(
      [],
    );
    const parsed = JSON.parse(output) as {
      pages: {
        flags: {
          found: string;
          expected: string;
          suggestion: string;
          counts: Record<string, number>;
          evidence: { file: string; text: string }[];
        }[];
      }[];
    };
    const entry = parsed.pages[0]?.flags[0];
    expect(entry?.found).toBe(hostile("sentence"));
    expect(entry?.expected).toBe(hostile("rewrite"));
    expect(entry?.suggestion).toBe(hostile("rewrite"));
    expect(entry?.counts).toEqual({ [hostile("{PRODUCT} template")]: 3 });
    expect(entry?.evidence[0]?.text).toBe(hostile("example text"));
  });
});

describe("a hostile chosen term", () => {
  const chosen = hostile("chosen");
  const flag = hostileFlag();
  const result = withResult({
    kind: "checked",
    linesChecked: { kind: "changed" },
    docType: undefined,
    flags: [
      {
        ...flag,
        flag: {
          ...flag.flag,
          winner: chosen,
          verdict: { ...flag.flag.verdict, teamChoice: chosen },
        },
      },
    ],
    noClearConvention: [],
  });

  it("never reaches the terminal raw", () => {
    const text = renderCheckText(result);
    expect(text).toContain('House style:  "chosen?[31m??end"');
    expect(text).toContain("Your team chose this term.");
    expect(unsafeCharacters(text)).toEqual([]);
  });

  it("is kept as one JSON string", () => {
    const output: unknown = JSON.parse(
      renderCheckJson(result, { tulisVersion: "1" }),
    );
    expect(output).toMatchObject({
      pages: [{ flags: [{ teamChoice: chosen }] }],
    });
  });
});
