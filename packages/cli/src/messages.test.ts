import {
  BaseCommitError,
  GitSetupError,
  NoProdRefError,
  TeamFileUseError,
  type IgnoreWarning,
  type HistoryFix,
  type HouseStyleReport,
  type IndexedDoc,
  type IndexStats,
  type CheckVerdict,
  type IndexWarning,
  type Observation,
  type ProdRef,
  type ReportDimension,
  type UndecidedCheck,
} from "@tulis/pena";
import { describe, expect, it } from "vitest";
import { errorMessage } from "./error-message.js";
import {
  CheckFileError,
  type CheckWarning,
  type NotCheckedReason,
} from "./commands/check-result.js";
import { DiscoverReviewFileError } from "./commands/discover-errors.js";
import {
  baseCommitErrorMessage,
  checkFileErrorMessage,
  discoverFoundMessage,
  discoverNotFoundMessage,
  discoverSummaryLines,
  checkSummaryMessage,
  checkCountsMessage,
  checkDismissedMessage,
  checkDocsMessage,
  checkEditorsMessage,
  checkExampleMessage,
  checkLevelMessage,
  checkScopeMessage,
  checkSentenceText,
  checkUsedInMessage,
  checkWarningMessage,
  notCheckedMessage,
  notJudgedCountsMessage,
  notJudgedLinesMessage,
  usesAllDocTypes,
  evidenceHistoryMessage,
  pageLineMessage,
  shallowCloneMessage,
  observationLines,
  plainCheckName,
  wholePageFallbackMessage,
  gitMissingMessage,
  historyFailedValue,
  historyReadValue,
  historySkippedValue,
  historyStatusMessage,
  indexSummaryLines,
  indexWarningMessage,
  missingFolderMessage,
  pendingFailedMessage,
  missingNamedFolderMessage,
  moreWarningsMessage,
  notGitRepoMessage,
  noProdRefMessage,
  progressMessage,
  repoTruncatedMessage,
  reviewFileErrorMessage,
  reviewFileProblemLine,
  reviewFileProblemsMessage,
  sameRepoMessage,
  reportSummaryMessage,
  teamFileMessage,
  unexpectedErrorMessage,
  unmatchedDisabledMessage,
  unusedPreferenceMessage,
} from "./messages.js";

const ESC = String.fromCodePoint(0x1b);
const BIDI = String.fromCodePoint(0x202e);
/** A hostile value: colour code, newline and bidi override. */
const HOSTILE = `a${ESC}[31m\nb${BIDI}c`;
const HOSTILE_SAFE = "a?[31m?b?c";

const MB = 1024 * 1024;
const COMMIT = "9f2c1e4aabbccddeeff00112233445566778899a";

const PROD: ProdRef = {
  branch: "main",
  ref: "refs/remotes/origin/main",
  commit: COMMIT,
  source: "remote",
};

const STATS: IndexStats = {
  docs: 1727,
  blobs: 1727,
  fromCache: 7,
  analysed: 1716,
  skipped: 3,
  nonEnglish: 1,
  tooLarge: 1,
  missing: 1,
  sameContent: 2,
};

function hasUnsafeCharacter(text: string): boolean {
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code <= 0x1f || (code >= 0x7f && code <= 0x9f) || code === 0x202e) {
      return true;
    }
  }
  return false;
}

function warn(path: string, size = 0): readonly IndexWarning[] {
  return [
    { kind: "skipped-entry", path, reason: "symlink" },
    { kind: "skipped-entry", path, reason: "submodule" },
    { kind: "skipped-entry", path, reason: "unsafe-path" },
    { kind: "undecodable-name", path },
    { kind: "too-large", path, size },
    { kind: "missing-blob", path },
    {
      kind: "skipped-doc",
      path,
      reason: "invalid-mdx",
      message: undefined,
      line: undefined,
      column: undefined,
    },
    {
      kind: "skipped-doc",
      path,
      reason: "too-deep",
      message: undefined,
      line: undefined,
      column: undefined,
    },
    {
      kind: "skipped-doc",
      path,
      reason: "preparation-error",
      message: undefined,
      line: undefined,
      column: undefined,
    },
    {
      kind: "skipped-doc",
      path,
      reason: "time-limit",
      message: undefined,
      line: undefined,
      column: undefined,
    },
    {
      kind: "extractor-problem",
      path,
      extractorId: "shape.title",
      problem: "threw",
      count: 1,
    },
    {
      kind: "extractor-problem",
      path,
      extractorId: "shape.title",
      problem: "bad-finding",
      count: 3,
    },
    {
      kind: "extractor-problem",
      path,
      extractorId: "shape.title",
      problem: "too-many",
      count: 37,
    },
  ];
}

function dimension(
  name: string,
  status: ReportDimension["status"],
): ReportDimension {
  return {
    dimension: name,
    status,
    winner: undefined,
    totalObservations: 0,
    docs: 0,
    values: [],
    otherValues: 0,
    otherObservations: 0,
  };
}

function makeReport(
  conventionCount: number,
  dimensions: readonly ReportDimension[],
  analysedDocs = 1727,
): HouseStyleReport {
  return {
    prod: {
      branch: "main",
      ref: "refs/remotes/origin/main",
      commit: COMMIT,
      committedAt: "2026-11-26T10:00:00Z",
    },
    settings: {
      threshold: 0.7,
      minDocs: 5,
      docTypeMinDocs: 5,
      frontmatterKey: undefined,
    },
    recency: { kind: "weighted", halfLifeDays: 730, complete: true },
    totals: {
      listedDocs: analysedDocs,
      analysedDocs,
      skipped: 0,
      nonEnglish: 0,
      tooLarge: 0,
      missing: 0,
      untypedDocs: 0,
    },
    tooFewDocs: undefined,
    conventionCount,
    teamTerms: [],
    repo: { docs: analysedDocs, dimensions, commonSections: [] },
    docTypes: [],
    evidenceUnavailableDocs: 0,
  };
}

describe("notGitRepoMessage", () => {
  const first = "Not a git repo. Run Tulis inside your docs repo.";

  it("is one line without git's words", () => {
    expect(notGitRepoMessage(undefined)).toBe(first);
  });

  it("adds git's own words last, on a second line", () => {
    expect(notGitRepoMessage("detected dubious ownership")).toBe(
      `${first}\ngit: detected dubious ownership`,
    );
  });

  it("makes git's words safe", () => {
    expect(notGitRepoMessage(HOSTILE)).toBe(`${first}\ngit: ${HOSTILE_SAFE}`);
  });
});

describe("noProdRefMessage", () => {
  it("names the branch and what to do", () => {
    const error = new NoProdRefError("main", ["refs/heads/main"]);
    expect(noProdRefMessage(error)).toBe(
      "Can't find your prod branch, main. Run git fetch origin main, or set prodBranch in .tulis/config.yaml.",
    );
  });

  it("makes the branch safe", () => {
    expect(noProdRefMessage(new NoProdRefError(HOSTILE, []))).toBe(
      `Can't find your prod branch, ${HOSTILE_SAFE}. Run git fetch origin <branch>, or set prodBranch in .tulis/config.yaml.`,
    );
  });

  it.each([
    ["release/2.x", "release/2.x"],
    ["docs;notes", '"docs;notes"'],
    ["docs&notes", "<branch>"],
    ["main;$(x)", "<branch>"],
    ["a|b", "<branch>"],
  ])("types the branch %s in the command as %s", (branch, typed) => {
    expect(noProdRefMessage(new NoProdRefError(branch, []))).toBe(
      `Can't find your prod branch, ${branch}. Run git fetch origin ${typed}, or set prodBranch in .tulis/config.yaml.`,
    );
  });
});

describe("gitMissingMessage", () => {
  it("returns the error's message", () => {
    const error = new GitSetupError("not-found", "Git is not installed.");
    expect(gitMissingMessage(error)).toBe("Git is not installed.");
  });

  it("makes the message safe and caps it at 500 characters", () => {
    const hostile = new GitSetupError("not-found", HOSTILE);
    expect(gitMissingMessage(hostile)).toBe(HOSTILE_SAFE);
    const long = new GitSetupError("not-found", "x".repeat(600));
    expect(gitMissingMessage(long)).toBe(`${"x".repeat(500)}...`);
  });
});

describe("teamFileMessage", () => {
  it("returns the error's multi-line message as is", () => {
    const error = new TeamFileUseError(".tulis/config.yaml", [
      { key: "include", line: 4, message: "Must be a list." },
    ]);
    expect(teamFileMessage(error)).toBe(error.message);
    expect(teamFileMessage(error)).toContain("Must be a list.");
  });
});

describe("unexpectedErrorMessage", () => {
  const start = "Unexpected error:";

  it("uses an Error's message, never its stack", () => {
    const text = unexpectedErrorMessage(new Error("boom"));
    expect(text).toBe(`${start} boom`);
    expect(text).not.toContain("    at ");
  });

  it("uses String() for anything else", () => {
    expect(unexpectedErrorMessage("plain")).toBe(`${start} plain`);
    expect(unexpectedErrorMessage(42)).toContain("Unexpected error: 42");
    expect(unexpectedErrorMessage(undefined)).toContain(
      "Unexpected error: undefined",
    );
  });

  it("makes the message safe", () => {
    expect(unexpectedErrorMessage(new Error(HOSTILE))).toBe(
      `${start} ${HOSTILE_SAFE}`,
    );
    expect(unexpectedErrorMessage(HOSTILE)).toContain(HOSTILE_SAFE);
  });
});

describe("indexWarningMessage", () => {
  const P = "docs/a.md";

  it("words every kind and reason", () => {
    const expected = [
      `Skipped ${P}: it's a link to another file`,
      `Skipped ${P}: it belongs to a git submodule`,
      `Skipped ${P}: unsafe characters in its name`,
      `Skipped ${P}: git can't read its name`,
      `Skipped ${P}: 2.3 MB, over the 1 MB limit (maxFileSize in .tulis/config.yaml)`,
      `Skipped ${P}: its content isn't in this partial clone`,
      `Skipped ${P}: MDX error`,
      `Skipped ${P}: lists or quotes nested too deeply`,
      `Skipped ${P}: can't be read`,
      `Skipped ${P}: took too long to read, will retry next time`,
      `Some results missing for ${P}: check shape.title failed`,
      `Some results missing for ${P}: check shape.title gave 3 unusable results`,
      `Some results missing for ${P}: check shape.title went 37 over the limit for one page`,
    ];
    const actual = warn(P, Math.round(2.3 * MB)).map((w) =>
      indexWarningMessage(w, MB),
    );
    expect(actual).toEqual(expected);
  });

  it("adds the position and the MDX reader's words for invalid MDX", () => {
    const base = {
      kind: "skipped-doc",
      path: P,
      reason: "invalid-mdx",
    } as const;
    const start = `Skipped ${P}: MDX error`;
    const full = indexWarningMessage(
      { ...base, message: "Unexpected token.", line: 3, column: 4 },
      MB,
    );
    expect(full).toBe(`${start} at line 3, column 4 (Unexpected token.)`);
    expect(
      indexWarningMessage(
        { ...base, message: undefined, line: 3, column: undefined },
        MB,
      ),
    ).toBe(`${start} at line 3`);
    expect(
      indexWarningMessage(
        { ...base, message: "Oops.", line: undefined, column: 4 },
        MB,
      ),
    ).toBe(`${start} (Oops.)`);
    expect(
      indexWarningMessage(
        { ...base, message: undefined, line: undefined, column: undefined },
        MB,
      ),
    ).toBe(start);
  });

  it("adds the details for a preparation error when given", () => {
    const text = indexWarningMessage(
      {
        kind: "skipped-doc",
        path: P,
        reason: "preparation-error",
        message: "Bad front matter.",
        line: undefined,
        column: undefined,
      },
      MB,
    );
    expect(text).toBe(`Skipped ${P}: can't be read (Bad front matter.)`);
  });

  it("pluralises extractor results", () => {
    const base = {
      kind: "extractor-problem",
      path: P,
      extractorId: "headings",
    } as const;
    const start = `Some results missing for ${P}: check headings`;
    expect(
      indexWarningMessage({ ...base, problem: "bad-finding", count: 1 }, MB),
    ).toBe(`${start} gave 1 unusable result`);
    expect(
      indexWarningMessage({ ...base, problem: "too-many", count: 1234 }, MB),
    ).toBe(`${start} went 1,234 over the limit for one page`);
  });

  it("shows sizes in the right unit", () => {
    const text = indexWarningMessage(
      { kind: "too-large", path: P, size: 12800 },
      2048,
    );
    expect(text).toContain("12.5 KB, over the 2 KB limit");
  });

  it("makes paths, ids and parser messages safe in every kind", () => {
    const all = [
      ...warn(HOSTILE, MB),
      {
        kind: "skipped-doc",
        path: HOSTILE,
        reason: "invalid-mdx",
        message: HOSTILE,
        line: 1,
        column: 1,
      },
      {
        kind: "skipped-doc",
        path: HOSTILE,
        reason: "preparation-error",
        message: HOSTILE,
        line: undefined,
        column: undefined,
      },
      {
        kind: "extractor-problem",
        path: "ok.md",
        extractorId: HOSTILE,
        problem: "threw",
        count: 1,
      },
    ] satisfies readonly IndexWarning[];
    for (const warning of all) {
      const text = indexWarningMessage(warning, MB);
      expect(hasUnsafeCharacter(text)).toBe(false);
      expect(text).toContain(HOSTILE_SAFE);
    }
  });

  it("makes the parser message safe on its own", () => {
    const text = indexWarningMessage(
      {
        kind: "skipped-doc",
        path: P,
        reason: "invalid-mdx",
        message: HOSTILE,
        line: undefined,
        column: undefined,
      },
      MB,
    );
    expect(text).toBe(`Skipped ${P}: MDX error (${HOSTILE_SAFE})`);
  });

  it("cuts a long path at 300 characters", () => {
    const text = indexWarningMessage(
      { kind: "missing-blob", path: "p".repeat(400) },
      MB,
    );
    expect(text).toContain(`${"p".repeat(300)}...`);
    expect(text).not.toContain("p".repeat(301));
  });
});

describe("moreWarningsMessage", () => {
  it("pluralises and adds commas", () => {
    expect(moreWarningsMessage(1234)).toBe("+ 1,234 more warnings");
    expect(moreWarningsMessage(1)).toBe("+ 1 more warning");
  });
});

describe("unmatchedDisabledMessage", () => {
  it("names the group in double quotes", () => {
    expect(unmatchedDisabledMessage("x")).toBe(
      'Note: .tulis/variants.yaml turns off "x", but there is no built-in group with that name.',
    );
  });

  it("makes the id safe", () => {
    expect(unmatchedDisabledMessage(HOSTILE)).toContain(`"${HOSTILE_SAFE}"`);
  });
});

describe("unusedPreferenceMessage", () => {
  it("names the group in double quotes", () => {
    expect(unusedPreferenceMessage("x")).toBe(
      'Note: .tulis/variants.yaml picks a term for "x", but no built-in group with that name is in use.',
    );
  });

  it("makes the id safe", () => {
    expect(unusedPreferenceMessage(HOSTILE)).toContain(`"${HOSTILE_SAFE}"`);
  });
});

describe("progressMessage", () => {
  it("shows done and total with commas", () => {
    expect(progressMessage({ done: 1234, total: 4083 })).toBe(
      "Reading docs: 1,234 of 4,083",
    );
    expect(progressMessage({ done: 0, total: 0 })).toBe("Reading docs: 0 of 0");
  });
});

describe("indexSummaryLines", () => {
  const NOTHING_LEFT_OUT = {
    tooLarge: 0,
    missing: 0,
    sameContent: 0,
    skipped: 0,
    nonEnglish: 0,
  };
  /** One doc that was read for each content ID. */
  const readDocs = (blobIds: readonly string[]): IndexedDoc[] =>
    blobIds.map((blobId, index) => ({
      path: `docs/${String(index)}.md`,
      blobId,
      syntax: "markdown",
      outcome: "analysed",
      docType: undefined,
      weight: 1,
    }));
  const SUMMARY = {
    prod: { ...PROD, ref: "refs/heads/main", source: "local" },
    prodAge: "26 days ago",
    docs: readDocs(["a"]),
    elapsedMs: 54_800,
    edits: { text: "up to date" },
  } as const;

  it("shows a title, then one line for each thing to say", () => {
    expect(
      indexSummaryLines({
        ...SUMMARY,
        stats: {
          ...STATS,
          ...NOTHING_LEFT_OUT,
          docs: 3159,
          tooLarge: 1,
        },
        docs: readDocs(["a", "a", "b", "a", "b"]),
      }),
    ).toEqual([
      "Indexed 3,159 docs on main in 54.8 s",
      "",
      "  Commit    9f2c1e4, 26 days ago",
      "  Read      3,155 docs",
      "  Left out  1 too large, 3 copies of another doc",
      "  Edits     up to date",
    ]);
  });

  it("leaves the left-out line out when every count is 0, with one doc", () => {
    expect(
      indexSummaryLines({
        ...SUMMARY,
        stats: {
          ...STATS,
          ...NOTHING_LEFT_OUT,
          docs: 1,
        },
      }),
    ).toEqual([
      "Indexed 1 doc on main in 54.8 s",
      "",
      "  Commit  9f2c1e4, 26 days ago",
      "  Read    1 doc",
      "  Edits   up to date",
    ]);
  });

  it("lists only the reasons that apply, each in turn", () => {
    const leftOut = (
      counts: Partial<typeof NOTHING_LEFT_OUT>,
      docs = readDocs(["a"]),
    ): string | undefined =>
      indexSummaryLines({
        ...SUMMARY,
        stats: { ...STATS, ...NOTHING_LEFT_OUT, ...counts },
        docs,
      })
        .find((line) => line.startsWith("  Left out"))
        ?.slice("  Left out  ".length);
    expect(leftOut({})).toBeUndefined();
    expect(leftOut({ tooLarge: 1200 })).toBe("1,200 too large");
    expect(leftOut({}, readDocs(["a", "a"]))).toBe("1 copy of another doc");
    expect(leftOut({ skipped: 2, nonEnglish: 2 })).toBe("2 not English");
    expect(leftOut({ skipped: 1 })).toBe("1 skipped");
    expect(leftOut({ missing: 2 })).toBe("2 missing");
    expect(
      leftOut(
        { tooLarge: 1, skipped: 3, nonEnglish: 1, missing: 1 },
        readDocs(["a", "a", "a"]),
      ),
    ).toBe(
      "1 too large, 2 copies of another doc, 1 not English, 2 skipped, 1 missing",
    );
  });

  it("counts each doc once, as read or as left out", () => {
    // Two skipped docs with the same content are 2 skipped, not a copy too.
    const [first, second] = readDocs(["bad", "bad"]);
    const docs: IndexedDoc[] = [
      ...readDocs(["a", "b", "b"]),
      ...[first, second].flatMap((doc) =>
        doc === undefined ? [] : [{ ...doc, outcome: "skipped" as const }],
      ),
    ];
    const lines = indexSummaryLines({
      ...SUMMARY,
      stats: {
        ...STATS,
        docs: 7,
        skipped: 2,
        nonEnglish: 0,
        tooLarge: 1,
        missing: 1,
        sameContent: 2,
      },
      docs,
    });
    expect(lines[3]).toBe("  Read      2 docs");
    expect(lines[4]).toBe(
      "  Left out  1 too large, 1 copy of another doc, 2 skipped, 1 missing",
    );
  });

  it("names the ref when it is not the branch", () => {
    expect(
      indexSummaryLines({ ...SUMMARY, prod: PROD, stats: STATS }),
    ).toContain("  Commit    9f2c1e4 (origin/main), 26 days ago");
  });

  it("makes the branch, the ref and the commit safe", () => {
    const text = indexSummaryLines({
      ...SUMMARY,
      prod: {
        ...PROD,
        branch: HOSTILE,
        ref: `refs/heads/other-${HOSTILE}`,
        commit: `${ESC}[31m\nabcdef`,
      },
      stats: STATS,
    });
    expect(text[0]).toContain(`docs on ${HOSTILE_SAFE} in`);
    expect(text[2]).toContain(`?[31m?a (other-${HOSTILE_SAFE})`);
    for (const line of text) expect(hasUnsafeCharacter(line)).toBe(false);
  });
});

describe("reportSummaryMessage", () => {
  const say = (report: HouseStyleReport): string =>
    reportSummaryMessage({ report, prodAge: "3 days ago" });

  it("gives the counts, the branch, the age and the commit on one line", () => {
    expect(say(makeReport(23, [dimension("a", "no-clear-convention")]))).toBe(
      "23 conventions from 1,727 docs on main, 3 days ago (9f2c1e4)",
    );
  });

  it("uses the singular", () => {
    expect(say(makeReport(1, [], 1))).toBe(
      "1 convention from 1 doc on main, 3 days ago (9f2c1e4)",
    );
  });

  it("makes the branch and the commit safe", () => {
    const base = makeReport(0, []);
    const text = say({
      ...base,
      prod: { ...base.prod, branch: HOSTILE, commit: `${ESC}[31m\nabcdef` },
    });
    expect(text).toContain(`docs on ${HOSTILE_SAFE}, 3 days ago (?[31m?a)`);
    expect(hasUnsafeCharacter(text)).toBe(false);
  });
});

describe("missingFolderMessage", () => {
  it("is a fixed sentence", () => {
    expect(missingFolderMessage()).toBe(
      "Can't open the current folder. It may have been moved or deleted.",
    );
  });
});

describe("missingNamedFolderMessage", () => {
  it("names the folder as typed", () => {
    expect(missingNamedFolderMessage("../docs")).toBe(
      "Can't open the folder ../docs.",
    );
  });

  it("shows control characters escaped and a long name cut", () => {
    const text = missingNamedFolderMessage(`a${ESC}[31m${"b".repeat(400)}`);
    expect(hasUnsafeCharacter(text)).toBe(false);
    expect(text.length).toBeLessThan(400);
  });
});

describe("check messages", () => {
  it("words each file problem", () => {
    expect(checkFileErrorMessage("missing", "docs/a.md")).toBe(
      "Can't find docs/a.md.",
    );
    expect(checkFileErrorMessage("not-a-file", "docs")).toBe(
      "docs isn't a file.",
    );
    expect(checkFileErrorMessage("link", "docs/a.md")).toBe(
      "docs/a.md is a link or in a linked folder. Use the real file's path.",
    );
    expect(checkFileErrorMessage("outside-repo", "../a.md")).toBe(
      "../a.md is outside this repo.",
    );
    expect(checkFileErrorMessage("bad-name", "a.md")).toBe(
      "Can't check a.md: unsafe characters in its name.",
    );
  });

  it("maps a CheckFileError through errorMessage", () => {
    expect(errorMessage(new CheckFileError("missing", "x.md"))).toBe(
      "Can't find x.md.",
    );
  });

  it("keeps a long argument to 300 characters, then three dots", () => {
    const message = checkFileErrorMessage("missing", "a".repeat(400));
    expect(message).toContain(`${"a".repeat(300)}...`);
    expect(message).not.toContain("a".repeat(301));
  });

  it("makes the argument safe", () => {
    const message = checkFileErrorMessage(
      "missing",
      `a${ESC}[31m${String.fromCodePoint(0x202e)}b`,
    );
    expect(message).toContain("a?[31m?b");
    expect(message).not.toContain(ESC);
  });

  it("names checks: terms get a Wording prefix", () => {
    expect(plainCheckName("term.sign-in")).toBe("Wording: Sign in");
    expect(plainCheckName("term.sign-in.verb")).toBe("Wording: Sign in (verb)");
    expect(plainCheckName("term.how-to.before-noun")).toBe(
      "Wording: How to (before a noun)",
    );
    expect(plainCheckName("term.how-to.elsewhere")).toBe(
      "Wording: How to (elsewhere)",
    );
    expect(plainCheckName("heading.case.h1")).toBe("Page title case");
  });

  it("names the sentence pattern check", () => {
    expect(plainCheckName("template.rewrite")).toBe("Common sentence pattern");
  });

  it("keeps a sentence as written, made safe and cut at 300 characters", () => {
    const hostile = `a${ESC}[31m${String.fromCodePoint(0x202e)}b`;
    expect(checkSentenceText("a b")).toBe("a b");
    expect(checkSentenceText(hostile)).toBe("a?[31m?b");
    expect(checkSentenceText("a".repeat(400))).toBe(`${"a".repeat(300)}...`);
  });

  it("counts the docs of a suggestion, one or many", () => {
    expect(checkDocsMessage(1)).toBe("1 doc");
    expect(checkDocsMessage(40)).toBe("40 docs");
    expect(checkDocsMessage(1200)).toBe("1,200 docs");
  });

  it("counts the flags, leaving out a zero", () => {
    expect(checkCountsMessage(0, 0)).toBe("No flags.");
    expect(checkCountsMessage(8, 2)).toBe("10 flags: 8 strong, 2 hints.");
    expect(checkCountsMessage(0, 2)).toBe("2 flags: 2 hints.");
    expect(checkCountsMessage(2, 0)).toBe("2 flags: 2 strong.");
    expect(checkCountsMessage(1, 0)).toBe("1 flag: 1 strong.");
    expect(checkCountsMessage(0, 1)).toBe("1 flag: 1 hint.");
    expect(checkCountsMessage(1200, 1)).toBe(
      "1,201 flags: 1,200 strong, 1 hint.",
    );
  });

  it("says which lines were checked", () => {
    expect(checkScopeMessage({ kind: "changed" })).toBe(
      "Changed lines checked.",
    );
    expect(checkScopeMessage({ kind: "new-file" })).toBe(
      "New page, every line checked.",
    );
    expect(checkScopeMessage({ kind: "whole-page" })).toBe(
      "Whole page checked.",
    );
    expect(
      checkScopeMessage({ kind: "whole-page-fallback", reason: "no-head" }),
    ).toBe("Whole page checked.");
  });

  it("writes the path and line of an example so a terminal can open it", () => {
    expect(
      checkExampleMessage({ file: "a.md", line: 1052, text: "Log in." }),
    ).toBe('a.md:1052  "Log in."');
  });

  it("lists each observation line once, in order", () => {
    const at = (line: number): Observation => ({
      dimension: "d",
      value: "v",
      range: { start: 0, end: 1 },
      line,
      text: "t",
    });
    expect(observationLines([at(5), at(2), at(5), at(9)])).toEqual([5, 2, 9]);
  });

  it("says nothing about the doc type when the page has none", () => {
    const verdict: CheckVerdict = {
      dimension: "term.a",
      scope: { kind: "repo", reason: "doc-type-not-in-prod" },
      decision: {
        dimension: "term.a",
        status: "convention",
        winner: "a",
        totalObservations: 3,
        docs: 3,
        values: [
          {
            value: "a",
            observations: 3,
            docs: 3,
            share: 1,
            evidence: [],
            spelling: undefined,
          },
        ],
        otherValues: 0,
        otherObservations: 0,
      },
    };
    expect(usesAllDocTypes(verdict, undefined)).toBe(false);
    expect(usesAllDocTypes(verdict, "guides")).toBe(true);
    expect(
      usesAllDocTypes(
        {
          ...verdict,
          scope: { kind: "repo", reason: "too-few-docs-in-doc-type" },
        },
        "guides",
      ),
    ).toBe(true);
    expect(
      usesAllDocTypes(
        { ...verdict, scope: { kind: "repo", reason: "no-doc-type" } },
        "guides",
      ),
    ).toBe(false);
    expect(checkUsedInMessage(verdict, "a")).toBe("3 of 3 docs");
    expect(
      checkUsedInMessage(
        { ...verdict, scope: { kind: "doc-type", docType: "ci" } },
        "a",
      ),
    ).toBe('3 of 3 "ci" docs');
    expect(
      checkUsedInMessage(
        { ...verdict, decision: { ...verdict.decision, docs: 1 } },
        "b",
      ),
    ).toBe("0 of 1 doc");
  });

  it("words a split check with one value, several and none", () => {
    const check = (
      docs: readonly number[],
      otherValues = 0,
    ): UndecidedCheck => ({
      verdict: {
        dimension: "heading.case.h1",
        scope: { kind: "repo", reason: "no-doc-type" },
        decision: {
          dimension: "heading.case.h1",
          status: "no-clear-convention",
          winner: undefined,
          totalObservations: 1,
          docs: 1,
          values: docs.map((count, index) => ({
            value: index === 0 ? "title" : "sentence",
            observations: count,
            docs: count,
            share: 1,
            evidence: [],
            spelling: undefined,
          })),
          otherValues,
          otherObservations: 0,
        },
      },
      observations: [],
    });
    expect(notJudgedCountsMessage(check([]))).toBe("no clear style");
    expect(notJudgedCountsMessage(check([1]))).toBe("1 doc Title case");
    expect(notJudgedCountsMessage(check([22, 3]))).toBe(
      "22 docs Title case, 3 Sentence case",
    );
    expect(notJudgedCountsMessage(check([22, 1, 1]))).toBe(
      "22 docs Title case, 1 Sentence case, 1 other style",
    );
    expect(notJudgedCountsMessage(check([22, 3], 2))).toBe(
      "22 docs Title case, 3 Sentence case, 2 other styles",
    );
  });

  it.each<[readonly number[], string]>([
    [[], ""],
    [[22], "Line 22"],
    [[12, 30], "Lines 12, 30"],
    [[12, 13], "Lines 12, 13"],
    [[17, 18, 19, 20], "Lines 17 to 20"],
    [[30, 5, 6, 7], "Lines 5 to 7, 30"],
    [[1, 3, 5, 7, 9], "Lines 1, 3, 5, 7, 9"],
    [[1, 3, 5, 7, 9, 11, 13, 15], "Lines 1, 3, 5, 7, 9, and 3 more"],
    [[1, 3, 5, 7, 9, 20, 21, 22], "Lines 1, 3, 5, 7, 9, and 3 more"],
    [[1000, 1001, 1002], "Lines 1,000 to 1,002"],
  ])("writes the lines %j", (lines, expected) => {
    expect(notJudgedLinesMessage(lines)).toBe(expected);
  });

  const skipped = (
    reason: "non-english" | "too-deep" | "preparation-error" | "time-limit",
  ): NotCheckedReason => ({
    kind: "skipped",
    analysis: {
      kind: "skipped",
      syntax: "markdown",
      reason,
      message: undefined,
      line: undefined,
      column: undefined,
    },
  });

  it.each<[NotCheckedReason, string]>([
    [{ kind: "not-markdown" }, "not a Markdown page"],
    [
      { kind: "not-in-docs-set" },
      "outside your docs set (include and exclude in .tulis/config.yaml)",
    ],
    [
      { kind: "too-large", size: 2_621_440, limit: 1_048_576 },
      "2.5 MB, over the 1 MB limit (maxFileSize in .tulis/config.yaml)",
    ],
    [skipped("non-english"), "doesn't look like English"],
    [skipped("too-deep"), "Markdown nested too deeply"],
    [skipped("preparation-error"), "can't be read"],
    [skipped("time-limit"), "took too long to read"],
    [
      {
        kind: "skipped",
        analysis: {
          kind: "skipped",
          syntax: "mdx",
          reason: "invalid-mdx",
          message: undefined,
          line: undefined,
          column: undefined,
        },
      },
      "MDX error",
    ],
    [
      {
        kind: "skipped",
        analysis: {
          kind: "skipped",
          syntax: "mdx",
          reason: "invalid-mdx",
          line: 12,
          message: "Expected a tag",
          column: 3,
        },
      },
      "MDX error on line 12 (Expected a tag)",
    ],
  ])("says why %j wasn't checked", (reason, expected) => {
    expect(notCheckedMessage(reason)).toBe(`Not checked: ${expected}.`);
  });

  it("words the notes about missing docs and ignore comments", () => {
    const say = (warning: CheckWarning): string =>
      checkWarningMessage(warning, "main", "a.md");
    expect(say({ kind: "evidence-docs-unavailable", count: 1 })).toBe(
      "Note: 1 doc missing from the cache, so some examples may be too. Run tulis index.",
    );
    expect(say({ kind: "evidence-docs-unavailable", count: 3 })).toBe(
      "Note: 3 docs missing from the cache, so some examples may be too. Run tulis index.",
    );
    expect(say({ kind: "more-ignore-comments", count: 1 })).toBe(
      "+ 1 more ignore comment problem",
    );
    expect(say({ kind: "more-ignore-comments", count: 4 })).toBe(
      "+ 4 more ignore comment problems",
    );
    expect(
      say({ kind: "prod-copy-unavailable", problem: "missing-object" }),
    ).toBe(
      "Note: a.md on main still counts toward your house style, because this clone doesn't have that version.",
    );
  });

  it.each<[IgnoreWarning["code"], string]>([
    [
      "unknown-form",
      "unknown ignore comment, no effect. Use tulis-ignore, tulis-ignore-start or tulis-ignore-end.",
    ],
    [
      "bad-check-id",
      "wrong check name in the ignore comment, no effect. Names look like term.sign-in.",
    ],
    ["too-many-checks", "ignore comment names more than 10 checks, no effect."],
    ["end-with-checks", "tulis-ignore-end can't name checks, no effect."],
    ["too-long", "ignore comment too long, no effect."],
    ["inline-comment", "ignore comment needs its own line, no effect."],
    ["not-alone", "ignore comment needs its own line, no effect."],
    ["nothing-to-ignore", "nothing after the ignore comment to ignore."],
    [
      "unclosed-start",
      "tulis-ignore-start has no end, so the rest of the page is ignored.",
    ],
    ["stray-end", "tulis-ignore-end has no start, no effect."],
  ])("words the ignore comment problem %s", (code, expected) => {
    expect(
      checkWarningMessage(
        { kind: "ignore-comment", warning: { code, line: 9, column: 1 } },
        "main",
        "a.md",
      ),
    ).toBe(`Line 9: ${expected}`);
  });
});

describe("tulis discover messages", () => {
  it("counts word groups and repos, with singular forms", () => {
    expect(discoverFoundMessage(2, 3)).toBe(
      "2 word groups spelled more than one way, in 3 repos",
    );
    expect(discoverFoundMessage(1, 1)).toBe(
      "1 word group spelled more than one way, in 1 repo",
    );
    expect(discoverFoundMessage(1234, 2)).toBe(
      "1,234 word groups spelled more than one way, in 2 repos",
    );
    expect(discoverFoundMessage(0, 2)).toBe(
      "Found no words spelled more than one way in 2 repos.",
    );
  });

  const SUMMARY = {
    groups: 43,
    repos: [{ name: "govuk", docs: 242, skipped: 0 }],
    path: "discovery-review.yaml",
    kept: 0,
    notFound: 0,
    undecided: true,
  };

  it("shows the title and a line for what was read, saved and next", () => {
    expect(discoverSummaryLines(SUMMARY)).toEqual([
      "43 word groups spelled more than one way, in 1 repo",
      "",
      "  Read      govuk, 242 docs",
      "  Saved in  discovery-review.yaml",
      "  Next      write accept or reject for each group in that file",
    ]);
  });

  it("shows several repos, skipped docs and earlier decisions", () => {
    expect(
      discoverSummaryLines({
        ...SUMMARY,
        repos: [
          { name: "a", docs: 1, skipped: 1200 },
          { name: "b", docs: 1500, skipped: 0 },
        ],
        kept: 1,
        notFound: 2,
        undecided: false,
      }),
    ).toEqual([
      "43 word groups spelled more than one way, in 2 repos",
      "",
      "  Read      a, 1 doc, 1,200 skipped",
      "            b, 1,500 docs",
      "  Saved in  discovery-review.yaml (1 earlier decision kept)",
      "",
      "2 earlier decisions had no match. They stay at the end of the file.",
    ]);
  });

  it("says how many earlier decisions have no group", () => {
    expect(discoverNotFoundMessage(1)).toBe(
      "1 earlier decision had no match. It stays at the end of the file.",
    );
  });

  it("words the large-repo note", () => {
    expect(repoTruncatedMessage("docs")).toBe(
      "docs: very large, some words not counted.",
    );
  });

  it("words the same-repo note and the review file problems", () => {
    expect(sameRepoMessage("docs/a", "docs")).toBe(
      "docs/a and docs are in the same repo, read once.",
    );
    expect(reviewFileProblemsMessage("r.yaml")).toBe(
      "Not saved: r.yaml has problems:",
    );
    expect(reviewFileProblemLine({ line: 1200, message: "Bad." })).toBe(
      "  Line 1,200: Bad.",
    );
    expect(reviewFileProblemLine({ message: "Bad." })).toBe("  Bad.");
    expect(reviewFileErrorMessage("r.yaml", "It is a link.")).toBe(
      "Can't use r.yaml: It is a link.",
    );
  });

  it("maps a review file error to its reason", () => {
    expect(
      errorMessage(new DiscoverReviewFileError("r.yaml", "It is a link.")),
    ).toBe("Can't use r.yaml: It is a link.");
  });

  it("shows every repo-derived or typed value safely", () => {
    const messages = [
      reviewFileProblemsMessage(HOSTILE),
      reviewFileProblemLine({ line: 1, message: HOSTILE }),
      reviewFileErrorMessage(HOSTILE, HOSTILE),
      sameRepoMessage(HOSTILE, HOSTILE),
      repoTruncatedMessage(HOSTILE),
      discoverSummaryLines({
        ...SUMMARY,
        repos: [{ name: HOSTILE, docs: 1, skipped: 0 }],
      }).join(" "),
      discoverSummaryLines({ ...SUMMARY, path: HOSTILE }).join(" "),
    ];
    for (const message of messages) {
      expect(hasUnsafeCharacter(message)).toBe(false);
      expect(message).toContain(HOSTILE_SAFE);
    }
  });
});

describe("history messages", () => {
  const READ = {
    kind: "read",
    continued: false,
    commitsListed: 1200,
    reachedLimit: false,
    groupSwaps: 5,
    otherPairs: 3,
    swaps: {
      groups: [],
      candidates: [],
      pairsOverLimit: 0,
      inCode: 0,
      inMarkup: 0,
    },
  } as const;

  it("shows the status line", () => {
    expect(historyStatusMessage()).toBe("Reading past edits");
  });

  it("gives the commits and the word swaps in the team's groups", () => {
    expect(historyReadValue(READ).text).toBe(
      "1,200 commits, 5 word swaps in your word groups",
    );
  });

  it("says when only the newest commits were read", () => {
    expect(
      historyReadValue({
        ...READ,
        commitsListed: 5000,
        reachedLimit: true,
        groupSwaps: 10,
        otherPairs: 0,
      }).text,
    ).toBe("newest 5,000 commits, 10 word swaps in your word groups");
  });

  it("writes singulars", () => {
    expect(
      historyReadValue({
        ...READ,
        commitsListed: 1,
        groupSwaps: 1,
        otherPairs: 0,
      }).text,
    ).toBe("1 commit, 1 word swap in your word groups");
    expect(
      historyReadValue({
        ...READ,
        continued: true,
        commitsListed: 1,
        groupSwaps: 0,
      }).text,
    ).toBe("1 new commit");
  });

  it("gives only the commits when no swap is in the team's groups", () => {
    const none = { ...READ, groupSwaps: 0 };
    expect(historyReadValue(none).text).toBe("1,200 commits");
    expect(
      historyReadValue({ ...none, commitsListed: 5000, reachedLimit: true })
        .text,
    ).toBe("newest 5,000 commits");
  });

  it("says the history is up to date", () => {
    expect(
      historyReadValue({ ...READ, continued: true, commitsListed: 0 }).text,
    ).toBe("up to date");
  });

  it("explains both skips", () => {
    expect(historySkippedValue("shallow-clone").text).toBe(
      "not read, this is a shallow clone. To include them: git fetch --unshallow",
    );
    expect(historySkippedValue("partial-clone").text).toBe(
      "not read, this is a partial clone",
    );
  });

  const failed = (error: unknown): string => historyFailedValue(error).text;

  it("explains a failure and drops one trailing full stop", () => {
    const tail = "The index is saved.";
    expect(failed(new Error("git broke."))).toBe(
      `not read (git broke). ${tail}`,
    );
    expect(failed(new Error("git broke..."))).toBe(
      `not read (git broke..). ${tail}`,
    );
    for (const bad of ["nope", new Error(""), new Error("."), new Error(" ")]) {
      expect(failed(bad)).toBe(
        `not read (something unexpected went wrong). ${tail}`,
      );
    }
  });

  it("cuts a long message to 300 characters", () => {
    const line = failed(new Error("x".repeat(1000)));
    expect(line).not.toContain("x".repeat(301));
    expect(line).toContain(`(${"x".repeat(300)}`);
  });

  it("makes control characters safe", () => {
    const line = failed(new Error("a\u001b[31m\nb\u202ec"));
    expect(line).not.toContain("\u001b");
    expect(line).not.toContain("\n");
    expect(line).not.toContain("\u202e");
  });
});

describe("pendingFailedMessage", () => {
  const tail = "The index is saved.";

  it("explains a failure and drops one trailing full stop", () => {
    expect(pendingFailedMessage(new Error("The cache is locked."))).toBe(
      `Couldn't save the suggested word pairs (The cache is locked). ${tail}`,
    );
    expect(pendingFailedMessage(new Error("git broke..."))).toBe(
      `Couldn't save the suggested word pairs (git broke..). ${tail}`,
    );
  });

  it("uses the same fallback reason as the history line", () => {
    for (const bad of ["nope", new Error(""), new Error("."), new Error(" ")]) {
      expect(pendingFailedMessage(bad)).toBe(
        `Couldn't save the suggested word pairs (something unexpected went wrong). ${tail}`,
      );
    }
  });

  it("cuts a long message to 300 characters", () => {
    const line = pendingFailedMessage(new Error("x".repeat(1000)));
    expect(line).not.toContain("x".repeat(301));
    expect(line).toContain(`(${"x".repeat(300)}`);
  });

  it("makes control characters safe", () => {
    const line = pendingFailedMessage(new Error("a\u001b[31m\nb\u202ec"));
    expect(line).not.toContain("\u001b");
    expect(line).not.toContain("\n");
    expect(line).not.toContain("\u202e");
  });
});

describe("check wording for edits and levels", () => {
  const fix = (commits: number): HistoryFix => ({
    from: "login",
    to: "log in",
    commits,
  });

  it("says Strong or Hint", () => {
    expect(checkLevelMessage("strong")).toBe("Strong");
    expect(checkLevelMessage("hint")).toBe("Hint");
  });

  it("names the edit editors made, with 1 commit and many commits", () => {
    expect(checkEditorsMessage(fix(4), "term.sign-in")).toBe(
      'changed "login" to "log in" in 4 commits',
    );
    expect(checkEditorsMessage(fix(1), "term.sign-in")).toBe(
      'changed "login" to "log in" in 1 commit',
    );
    expect(checkEditorsMessage(fix(1500), "term.sign-in")).toContain(
      "in 1,500 commits",
    );
  });

  it("counts the team's dismissals, one or many", () => {
    expect(checkDismissedMessage(1)).toBe("1 time");
    expect(checkDismissedMessage(3)).toBe("3 times");
    expect(checkDismissedMessage(1200)).toBe("1,200 times");
  });

  it("makes the words safe on one line, like the house style", () => {
    const line = checkEditorsMessage(
      { from: HOSTILE, to: `x${HOSTILE}`, commits: 2 },
      "term.sign-in",
    );
    expect(line).not.toContain(ESC);
    expect(line).not.toContain(BIDI);
    expect(line).not.toContain("\n");
    expect(line).toBe(
      `changed "${HOSTILE_SAFE}" to "x${HOSTILE_SAFE}" in 2 commits`,
    );
  });
});

describe("messages about --base", () => {
  it("says why the name can't be used", () => {
    expect(baseCommitErrorMessage("bad-name", "a..b")).toBe(
      '--base takes a commit ID or branch name, not "a..b".',
    );
    expect(baseCommitErrorMessage("not-found", "nope")).toBe(
      'Can\'t find the commit or branch "nope". In a shallow clone, fetch it first.',
    );
    const longest = "a".repeat(255);
    expect(baseCommitErrorMessage("not-found", longest)).toContain(longest);
  });

  it("keeps a typed name safe and on one line", () => {
    const hostile = `a${String.fromCodePoint(0x1b)}\nb${String.fromCodePoint(0x202e)}`;
    for (const reason of ["bad-name", "not-found"] as const) {
      const text = errorMessage(new BaseCommitError(hostile, reason));
      expect(text).toBe(baseCommitErrorMessage(reason, hostile));
      expect(text).not.toContain("\n");
      expect(text).not.toContain(String.fromCodePoint(0x1b));
      expect(text).not.toContain(String.fromCodePoint(0x202e));
    }
  });

  it("says in the base, not on main, for the compared version", () => {
    const say = (
      reason: Parameters<typeof wholePageFallbackMessage>[0],
      baseGiven = true,
    ): string => wholePageFallbackMessage(reason, "main", "a.md", baseGiven);
    expect(say("base-not-a-file")).toBe(
      "Whole page checked: a.md wasn't a normal file in the base.",
    );
    expect(say("base-too-large")).toBe(
      "Whole page checked: the version in the base is over the size limit.",
    );
    expect(say("base-missing-object")).toBe(
      "Whole page checked: this clone doesn't have the version in the base.",
    );
    expect(say("base-not-a-file", false)).toBe(
      "Whole page checked: a.md wasn't a normal file on main.",
    );
    expect(say("base-too-large", false)).toBe(
      "Whole page checked: the version on main is over the size limit.",
    );
    expect(say("base-missing-object", false)).toBe(
      "Whole page checked: this clone doesn't have the version on main.",
    );
    expect(say("no-head", false)).toBe(
      "Whole page checked: your branch has no commits yet.",
    );
    expect(say("no-merge-base", false)).toBe(
      "Whole page checked: can't find where your branch left main (common in a shallow clone).",
    );
    expect(say("too-many-changes")).toBe(
      "Whole page checked: too many changes to compare.",
    );
  });
});

describe("messages about a run of several pages", () => {
  it("counts the pages and the flags", () => {
    const say = (
      checked: number,
      notChecked: number,
      strong: number,
      hints: number,
    ): string => checkSummaryMessage({ checked, notChecked, strong, hints });
    expect(say(2, 1, 8, 2)).toBe(
      "3 pages: 2 checked, 1 not checked, 10 flags (8 strong, 2 hints)",
    );
    expect(say(2, 0, 0, 0)).toBe("2 pages: 2 checked, no flags");
    expect(say(1, 0, 1, 0)).toBe("1 page: 1 checked, 1 flag (1 strong)");
    expect(say(1, 0, 0, 1)).toBe("1 page: 1 checked, 1 flag (1 hint)");
    expect(say(0, 2, 0, 0)).toBe("2 pages: 0 checked, 2 not checked, no flags");
  });

  it("starts a page's line with its path, made safe", () => {
    const page = `a${String.fromCodePoint(0x1b)}\n.md`;
    expect(pageLineMessage(page, "Line 1: x")).toBe("a??.md: Line 1: x");
  });

  it("says why examples may not be the newest", () => {
    expect(evidenceHistoryMessage("limited")).toBe(
      "Note: past edits not fully read in time, so examples may be older.",
    );
    expect(evidenceHistoryMessage("unavailable")).toBe(
      "Note: past edits can't be read, so examples are picked by folder.",
    );
  });

  it("says what a shallow clone costs", () => {
    expect(shallowCloneMessage()).toBe(
      "Note: shallow clone, so past edits weren't used. Fetch the full history for surer results (fetch-depth: 0 in GitHub Actions).",
    );
  });
});
