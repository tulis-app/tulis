import {
  BaseCommitError,
  GitSetupError,
  NoProdRefError,
  TeamFileUseError,
  type Confidence,
  type HistoryFix,
  type HouseStyleReport,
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
import { CheckFileError } from "./commands/check-result.js";
import { DiscoverReviewFileError } from "./commands/discover-errors.js";
import {
  baseCommitErrorMessage,
  cacheRebuiltMessage,
  checkFileErrorMessage,
  discoverFoundMessage,
  discoverNextMessage,
  discoverNotFoundMessage,
  discoverSavedMessage,
  discoverTookMessage,
  checkRewriteSuggestionMessage,
  checkRewriteWhyMessage,
  checkRewriteYouWroteMessage,
  checkHowSureMessage,
  checkSummaryMessage,
  checkWhyMessages,
  evidenceHistoryMessage,
  pageLineMessage,
  shallowCloneMessage,
  notJudgedMessage,
  observationLines,
  plainCheckName,
  wholePageFallbackMessage,
  gitMissingMessage,
  historyFailedMessage,
  historyReadMessage,
  historySkippedMessage,
  historyStatusMessage,
  indexSummaryMessage,
  indexWarningMessage,
  missingFolderMessage,
  pendingFailedMessage,
  missingNamedFolderMessage,
  moreWarningsMessage,
  notGitRepoMessage,
  noProdRefMessage,
  progressMessage,
  prunedMessage,
  refreshMessage,
  repoReadMessage,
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
  const first =
    "Tulis learns from your prod branch in git, and this folder isn't a git repo. Run Tulis from inside a git repo.";

  it("is one line without git's words", () => {
    expect(notGitRepoMessage(undefined)).toBe(first);
  });

  it("adds git's own words last, on a second line", () => {
    expect(notGitRepoMessage("detected dubious ownership")).toBe(
      `${first}\nDetails from git: detected dubious ownership`,
    );
  });

  it("makes git's words safe", () => {
    const text = notGitRepoMessage(HOSTILE);
    expect(text).toBe(`${first}\nDetails from git: ${HOSTILE_SAFE}`);
  });
});

describe("noProdRefMessage", () => {
  const start =
    "Tulis learns your house style from your prod branch, main, but couldn't find it in this repo.";
  const advice =
    'Download it with "git fetch origin main", or name another branch with prodBranch in .tulis/config.yaml.';

  it("names the branch and the refs it looked for, short, last", () => {
    const error = new NoProdRefError("main", [
      "refs/remotes/origin/main",
      "refs/heads/main",
    ]);
    expect(noProdRefMessage(error)).toBe(
      `${start} ${advice} (It looked for origin/main and main.)`,
    );
  });

  it("joins three refs with commas and 'and'", () => {
    const error = new NoProdRefError("dev", ["refs/a", "refs/heads/b", "c"]);
    expect(noProdRefMessage(error)).toContain(
      "(It looked for refs/a, b and c.)",
    );
  });

  it("handles one ref and no refs", () => {
    expect(
      noProdRefMessage(new NoProdRefError("dev", ["refs/heads/dev"])),
    ).toContain("(It looked for dev.)");
    const none = noProdRefMessage(new NoProdRefError("main", []));
    expect(none).toBe(`${start} ${advice}`);
  });

  it("makes the branch and refs safe", () => {
    const error = new NoProdRefError(HOSTILE, [
      `refs/heads/${HOSTILE}`,
      `refs/remotes/origin/${HOSTILE}`,
    ]);
    const text = noProdRefMessage(error);
    expect(text).toBe(
      `Tulis learns your house style from your prod branch, ${HOSTILE_SAFE}, but couldn't find it in this repo. Download it with "git fetch origin ${HOSTILE_SAFE}", or name another branch with prodBranch in .tulis/config.yaml. (It looked for ${HOSTILE_SAFE} and origin/${HOSTILE_SAFE}.)`,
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
  const start =
    "Tulis stopped because something went wrong that it didn't expect. Details:";

  it("uses an Error's message, never its stack", () => {
    const text = unexpectedErrorMessage(new Error("boom"));
    expect(text).toBe(`${start} boom`);
    expect(text).not.toContain("    at ");
  });

  it("uses String() for anything else", () => {
    expect(unexpectedErrorMessage("plain")).toBe(`${start} plain`);
    expect(unexpectedErrorMessage(42)).toContain("Details: 42");
    expect(unexpectedErrorMessage(undefined)).toContain("Details: undefined");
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
      `Tulis skipped ${P} because it's a link to another file (a symbolic link). Tulis only reads real files.`,
      `Tulis skipped ${P} because it belongs to another repo inside this one (a git submodule).`,
      `Tulis skipped ${P} because its name has characters Tulis can't use safely.`,
      `Tulis skipped ${P} because git couldn't read the characters in its name.`,
      `Tulis skipped ${P} because it's 2.3 MB, and the limit is 1 MB. You can raise the limit with maxFileSize in .tulis/config.yaml.`,
      `Tulis skipped ${P} because this copy of the repo doesn't have its content. This happens when a repo is cloned without every file (a partial clone).`,
      `Tulis skipped ${P} because it has an MDX error.`,
      `Tulis skipped ${P} because it has lists or quotes nested too deeply to read safely.`,
      `Tulis skipped ${P} because it couldn't read it.`,
      `Tulis skipped ${P} because it took too long to read. It will try again next time.`,
      `Some results for ${P} are missing because one of Tulis's checks hit a problem on it. (Check: shape.title)`,
      `Some results for ${P} are missing because one of Tulis's checks gave 3 results Tulis couldn't use. (Check: shape.title)`,
      `Some results for ${P} are missing because one of Tulis's checks found 37 more results than Tulis keeps for one page. (Check: shape.title)`,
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
    const start = `Tulis skipped ${P} because it has an MDX error`;
    const full = indexWarningMessage(
      { ...base, message: "Unexpected token.", line: 3, column: 4 },
      MB,
    );
    expect(full).toBe(
      `${start} on line 3, column 4. The MDX reader said: Unexpected token.`,
    );
    expect(
      indexWarningMessage(
        { ...base, message: undefined, line: 3, column: undefined },
        MB,
      ),
    ).toBe(`${start} on line 3.`);
    expect(
      indexWarningMessage(
        { ...base, message: "Oops.", line: undefined, column: 4 },
        MB,
      ),
    ).toBe(`${start}. The MDX reader said: Oops.`);
    expect(
      indexWarningMessage(
        { ...base, message: undefined, line: undefined, column: undefined },
        MB,
      ),
    ).toBe(`${start}.`);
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
    expect(text).toBe(
      `Tulis skipped ${P} because it couldn't read it. Details: Bad front matter.`,
    );
  });

  it("pluralises extractor results, with the check last", () => {
    const base = {
      kind: "extractor-problem",
      path: P,
      extractorId: "headings",
    } as const;
    expect(
      indexWarningMessage({ ...base, problem: "bad-finding", count: 1 }, MB),
    ).toBe(
      `Some results for ${P} are missing because one of Tulis's checks gave 1 result Tulis couldn't use. (Check: headings)`,
    );
    expect(
      indexWarningMessage({ ...base, problem: "too-many", count: 1 }, MB),
    ).toBe(
      `Some results for ${P} are missing because one of Tulis's checks found 1 more result than Tulis keeps for one page. (Check: headings)`,
    );
    expect(
      indexWarningMessage({ ...base, problem: "too-many", count: 1234 }, MB),
    ).toContain("found 1,234 more results than");
  });

  it("shows sizes in the right unit", () => {
    const text = indexWarningMessage(
      { kind: "too-large", path: P, size: 12800 },
      2048,
    );
    expect(text).toContain("it's 12.5 KB, and the limit is 2 KB.");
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
    expect(text).toBe(
      `Tulis skipped ${P} because it has an MDX error. The MDX reader said: ${HOSTILE_SAFE}`,
    );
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
    expect(moreWarningsMessage(1234)).toBe(
      "There are 1,234 more warnings like these that Tulis didn't show.",
    );
    expect(moreWarningsMessage(12)).toBe(
      "There are 12 more warnings like these that Tulis didn't show.",
    );
    expect(moreWarningsMessage(1)).toBe(
      "There is 1 more warning like these that Tulis didn't show.",
    );
  });
});

describe("unmatchedDisabledMessage", () => {
  it("names the group in double quotes", () => {
    expect(unmatchedDisabledMessage("x")).toBe(
      `.tulis/variants.yaml turns off a word group called "x", but Tulis has no group with that name, so that line does nothing. Check the spelling against Tulis's built-in word groups.`,
    );
  });

  it("makes the id safe", () => {
    expect(unmatchedDisabledMessage(HOSTILE)).toContain(`"${HOSTILE_SAFE}"`);
  });
});

describe("unusedPreferenceMessage", () => {
  it("names the group in double quotes", () => {
    expect(unusedPreferenceMessage("x")).toBe(
      `.tulis/variants.yaml chooses a term for a built-in word group called "x", but Tulis isn't using a built-in group with that name, so that line does nothing. Check the spelling, or set "preferred" on your own group.`,
    );
  });

  it("makes the id safe", () => {
    expect(unusedPreferenceMessage(HOSTILE)).toContain(`"${HOSTILE_SAFE}"`);
  });
});

describe("progressMessage", () => {
  it("shows done and total with commas", () => {
    expect(progressMessage({ done: 1234, total: 4083 })).toBe(
      "Reading your docs: 1,234 of 4,083",
    );
    expect(progressMessage({ done: 0, total: 0 })).toBe(
      "Reading your docs: 0 of 0",
    );
  });
});

describe("indexSummaryMessage", () => {
  const NOTHING_LEFT_OUT = {
    tooLarge: 0,
    missing: 0,
    sameContent: 0,
    skipped: 0,
  };

  it("summarises the run in up to four sentences", () => {
    expect(
      indexSummaryMessage({
        prod: PROD,
        prodAge: "3 days ago",
        stats: STATS,
        elapsedMs: 11300,
      }),
    ).toBe(
      "Tulis read 1,727 docs from your prod branch, main, as it was 3 days ago. 1,716 were read fresh and 7 were reused from the last run. 1 was too large, 1 is missing from this copy of the repo, 2 are copies of another doc and 3 were skipped. Took 11.3 s (origin/main, commit 9f2c1e4).",
    );
  });

  it("words the left-out sentence in the plural", () => {
    const text = indexSummaryMessage({
      prod: PROD,
      prodAge: "3 days ago",
      stats: {
        ...STATS,
        tooLarge: 2,
        missing: 1,
        sameContent: 5,
        skipped: 3,
      },
      elapsedMs: 0,
    });
    expect(text).toContain(
      "2 were too large, 1 is missing from this copy of the repo, 5 are copies of another doc and 3 were skipped.",
    );
  });

  it("words each left-out part in the singular and the plural", () => {
    const base = { prod: PROD, prodAge: "today", elapsedMs: 0 };
    const sentence = (counts: Partial<typeof NOTHING_LEFT_OUT>): string => {
      const text = indexSummaryMessage({
        ...base,
        stats: { ...STATS, ...NOTHING_LEFT_OUT, ...counts },
      });
      return text.split(" Took ")[0]?.split("last run. ")[1] ?? "";
    };
    expect(sentence({ tooLarge: 1 })).toBe("1 was too large.");
    expect(sentence({ tooLarge: 1200 })).toBe("1,200 were too large.");
    expect(sentence({ missing: 1 })).toBe(
      "1 is missing from this copy of the repo.",
    );
    expect(sentence({ missing: 2 })).toBe(
      "2 are missing from this copy of the repo.",
    );
    expect(sentence({ sameContent: 1 })).toBe("1 is a copy of another doc.");
    expect(sentence({ sameContent: 5 })).toBe("5 are copies of another doc.");
    expect(sentence({ skipped: 1 })).toBe("1 was skipped.");
    expect(sentence({ skipped: 1200 })).toBe("1,200 were skipped.");
  });

  it("leaves the left-out sentence out when every count is 0", () => {
    const text = indexSummaryMessage({
      prod: PROD,
      prodAge: "today",
      stats: { ...STATS, ...NOTHING_LEFT_OUT },
      elapsedMs: 0,
    });
    expect(text).toBe(
      "Tulis read 1,727 docs from your prod branch, main, as it was today. 1,716 were read fresh and 7 were reused from the last run. Took 0.0 s (origin/main, commit 9f2c1e4).",
    );
  });

  it("uses the singular for one doc, and leaves out the ref when it is the branch", () => {
    const text = indexSummaryMessage({
      prod: { ...PROD, ref: "refs/heads/main", source: "local" },
      prodAge: "today",
      stats: {
        ...STATS,
        ...NOTHING_LEFT_OUT,
        docs: 1,
        analysed: 1,
        fromCache: 1,
      },
      elapsedMs: 40,
    });
    expect(text).toBe(
      "Tulis read 1 doc from your prod branch, main, as it was today. 1 was read fresh and 1 was reused from the last run. Took 0.0 s (commit 9f2c1e4).",
    );
  });

  it("makes the branch, the ref and the commit safe", () => {
    const text = indexSummaryMessage({
      prod: {
        ...PROD,
        branch: HOSTILE,
        ref: `refs/heads/other-${HOSTILE}`,
        commit: `${ESC}[31m\nabcdef`,
      },
      prodAge: "today",
      stats: STATS,
      elapsedMs: 0,
    });
    expect(text).toContain(`prod branch, ${HOSTILE_SAFE}, as it was`);
    expect(text).toContain(`(other-${HOSTILE_SAFE}, commit ?[31m?a).`);
    expect(hasUnsafeCharacter(text)).toBe(false);
  });
});

describe("refreshMessage", () => {
  it("says nothing when unchanged", () => {
    expect(refreshMessage("unchanged", STATS, "main")).toBeUndefined();
  });

  it("describes an incremental update", () => {
    expect(
      refreshMessage(
        "incremental",
        { ...STATS, analysed: 20, fromCache: 1707 },
        "main",
      ),
    ).toBe(
      "Tulis caught up with main: it read 20 docs that changed and reused 1,707 from the last run.",
    );
    expect(
      refreshMessage("incremental", { ...STATS, analysed: 1 }, "main"),
    ).toContain("it read 1 doc that changed and");
  });

  it("describes a full build", () => {
    expect(refreshMessage("full", STATS, "main")).toBe(
      "Tulis read all your docs on main again: 1,716 read, 7 reused from the last run.",
    );
  });

  it("makes the branch safe", () => {
    for (const freshness of ["incremental", "full"] as const) {
      const text = refreshMessage(freshness, STATS, HOSTILE);
      expect(text).toContain(HOSTILE_SAFE);
      expect(hasUnsafeCharacter(text ?? "")).toBe(false);
    }
  });
});

describe("cacheRebuiltMessage", () => {
  it("is a fixed sentence", () => {
    expect(cacheRebuiltMessage()).toBe(
      "Tulis had nothing saved from an earlier run that it could use, so it read every doc this time.",
    );
  });
});

describe("prunedMessage", () => {
  it("says nothing when every count is 0", () => {
    expect(
      prunedMessage({ manifests: 0, savedIndexes: 0, blobs: 0 }),
    ).toBeUndefined();
  });

  it("sums the three counts", () => {
    expect(prunedMessage({ manifests: 2, savedIndexes: 3, blobs: 7 })).toBe(
      "Tulis deleted 12 saved files it no longer needs.",
    );
    expect(prunedMessage({ manifests: 0, savedIndexes: 0, blobs: 1 })).toBe(
      "Tulis deleted 1 saved file it no longer needs.",
    );
    expect(prunedMessage({ manifests: 0, savedIndexes: 0, blobs: 1500 })).toBe(
      "Tulis deleted 1,500 saved files it no longer needs.",
    );
  });
});

describe("reportSummaryMessage", () => {
  it("words the run, with the split sentence when some have no clear style", () => {
    const dimensions = [
      ...Array.from({ length: 4 }, (_, i) =>
        dimension(`d${String(i)}`, "no-clear-convention"),
      ),
      dimension("e", "convention"),
      dimension("f", "too-few-docs"),
    ];
    expect(
      reportSummaryMessage({
        report: makeReport(23, dimensions),
        prodAge: "3 days ago",
        elapsedMs: 1200,
      }),
    ).toBe(
      "Tulis found 23 conventions in 1,727 docs on main, as it was 3 days ago. For 4 more, your docs are split, so there's no clear style. Took 1.2 s (origin/main, commit 9f2c1e4).",
    );
  });

  it("uses the singular, and leaves out the split sentence at zero", () => {
    const text = reportSummaryMessage({
      report: makeReport(1, [], 1),
      prodAge: "today",
      elapsedMs: 0,
    });
    expect(text).toBe(
      "Tulis found 1 convention in 1 doc on main, as it was today. Took 0.0 s (origin/main, commit 9f2c1e4).",
    );
  });

  it("says 'For 1 more' for one split", () => {
    const text = reportSummaryMessage({
      report: makeReport(2, [dimension("a", "no-clear-convention")]),
      prodAge: "today",
      elapsedMs: 0,
    });
    expect(text).toContain("For 1 more, your docs are split,");
  });

  it("does not call a check with a chosen term split", () => {
    const text = reportSummaryMessage({
      report: makeReport(0, [
        { ...dimension("a", "no-clear-convention"), teamChoice: "x" },
        dimension("b", "no-clear-convention"),
      ]),
      prodAge: "today",
      elapsedMs: 0,
    });
    expect(text).toContain("For 1 more, your docs are split,");
  });

  it("leaves out the ref when it is the branch", () => {
    const base = makeReport(0, []);
    const report: HouseStyleReport = {
      ...base,
      prod: { ...base.prod, ref: "refs/heads/main" },
    };
    expect(
      reportSummaryMessage({ report, prodAge: "today", elapsedMs: 0 }),
    ).toMatch(/ Took 0\.0 s \(commit 9f2c1e4\)\.$/);
  });

  it("makes the branch, the ref and the commit safe", () => {
    const base = makeReport(0, []);
    const report: HouseStyleReport = {
      ...base,
      prod: {
        branch: HOSTILE,
        ref: `refs/heads/other-${HOSTILE}`,
        commit: `${ESC}[31m\nabcdef`,
        committedAt: "2026-11-26T10:00:00Z",
      },
    };
    const text = reportSummaryMessage({
      report,
      prodAge: "today",
      elapsedMs: 0,
    });
    expect(text).toContain(`docs on ${HOSTILE_SAFE}, as it was`);
    expect(text).toContain(`(other-${HOSTILE_SAFE}, commit ?[31m?a).`);
    expect(hasUnsafeCharacter(text)).toBe(false);
  });
});

describe("missingFolderMessage", () => {
  it("is a fixed sentence", () => {
    expect(missingFolderMessage()).toBe(
      "Tulis can't open the current folder. It may have been moved or deleted.",
    );
  });
});

describe("missingNamedFolderMessage", () => {
  it("names the folder as typed", () => {
    expect(missingNamedFolderMessage("../docs")).toBe(
      "Tulis can't open the folder ../docs. Check the name and try again.",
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
      "Tulis can't find docs/a.md. Check the file name and try again.",
    );
    expect(checkFileErrorMessage("not-a-file", "docs")).toBe(
      "docs isn't a file. Give Tulis one Markdown page to check, for example docs/index.md.",
    );
    expect(checkFileErrorMessage("link", "docs/a.md")).toBe(
      "docs/a.md is a link, or is inside a linked folder. Tulis only checks real files, so give it the path of the file itself.",
    );
    expect(checkFileErrorMessage("outside-repo", "../a.md")).toBe(
      "../a.md is outside this git repo, so Tulis can't check it against your house style.",
    );
    expect(checkFileErrorMessage("bad-name", "a.md")).toBe(
      "Tulis can't check a.md: its name has characters Tulis doesn't accept.",
    );
  });

  it("maps a CheckFileError through errorMessage", () => {
    expect(errorMessage(new CheckFileError("missing", "x.md"))).toBe(
      "Tulis can't find x.md. Check the file name and try again.",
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

  it("words the rewrite lines", () => {
    expect(checkRewriteYouWroteMessage("a b")).toBe("   You wrote:    a b");
    expect(checkRewriteSuggestionMessage("B a.")).toBe("   Suggestion:   B a.");
    expect(checkRewriteWhyMessage(40)).toBe(
      "   Why:          40 of your docs write this kind of sentence this way.",
    );
    expect(checkRewriteWhyMessage(1)).toBe(
      "   Why:          1 of your docs writes this kind of sentence this way.",
    );
    expect(checkRewriteWhyMessage(1200)).toContain("1,200 of your docs write");
  });

  it("makes rewrite text safe and cuts it at 300 characters", () => {
    const hostile = `a${ESC}[31m${String.fromCodePoint(0x202e)}b`;
    expect(checkRewriteYouWroteMessage(hostile)).toBe(
      "   You wrote:    a?[31m?b",
    );
    expect(checkRewriteSuggestionMessage(hostile)).toBe(
      "   Suggestion:   a?[31m?b",
    );
    expect(checkRewriteYouWroteMessage("a".repeat(400))).toBe(
      `   You wrote:    ${"a".repeat(300)}...`,
    );
    expect(checkRewriteSuggestionMessage("a".repeat(400))).toBe(
      `   Suggestion:   ${"a".repeat(300)}...`,
    );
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
    expect(checkWhyMessages(verdict, "a", undefined, "main")).toEqual([
      "   Why:          Used in 3 of the 3 docs where this comes up.",
    ]);
    // A chosen term replaces the counts, and the line about where they came from.
    expect(
      checkWhyMessages(
        {
          ...verdict,
          scope: { kind: "repo", reason: "too-few-docs-in-doc-type" },
          teamChoice: "a",
        },
        "a",
        "guides",
        "main",
      ),
    ).toEqual(["   Why:          Your team chose this term."]);
  });

  it("words a check with one value and a check with none", () => {
    const check = (values: number): UndecidedCheck => ({
      verdict: {
        dimension: "heading.case.h1",
        scope: { kind: "repo", reason: "no-doc-type" },
        decision: {
          dimension: "heading.case.h1",
          status: "no-clear-convention",
          winner: undefined,
          totalObservations: 1,
          docs: 1,
          values: Array.from({ length: values }, () => ({
            value: "title",
            observations: 1,
            docs: 1,
            share: 1,
            evidence: [],
            spelling: undefined,
          })),
          otherValues: 0,
          otherObservations: 0,
        },
      },
      observations: [],
    });
    expect(notJudgedMessage(check(1))).toBe(
      "   Page title case: 1 doc uses Title case.",
    );
    expect(notJudgedMessage(check(0))).toBe(
      "   Page title case: Tulis found no clear style.",
    );
  });
});

describe("tulis discover messages", () => {
  it("counts word groups and repos, with singular forms", () => {
    expect(discoverFoundMessage(2, 3)).toBe(
      "Found 2 word groups spelled more than one way in 3 repos.",
    );
    expect(discoverFoundMessage(1, 1)).toBe(
      "Found 1 word group spelled more than one way in 1 repo.",
    );
    expect(discoverFoundMessage(1234, 2)).toBe(
      "Found 1,234 word groups spelled more than one way in 2 repos.",
    );
    expect(discoverFoundMessage(0, 2)).toBe(
      "Found no words spelled more than one way in 2 repos.",
    );
    expect(discoverFoundMessage(0, 1)).toBe(
      "Found no words spelled more than one way in 1 repo.",
    );
  });

  it("says where the file was saved and how many decisions it kept", () => {
    expect(discoverSavedMessage("review.yaml", 0)).toBe(
      "Saved them to review.yaml.",
    );
    expect(discoverSavedMessage("review.yaml", 1)).toBe(
      "Saved them to review.yaml, keeping 1 earlier decision.",
    );
    expect(discoverSavedMessage("review.yaml", 1200)).toBe(
      "Saved them to review.yaml, keeping 1,200 earlier decisions.",
    );
  });

  it("says how many earlier decisions have no group", () => {
    expect(discoverNotFoundMessage(1)).toBe(
      "1 of those decisions is for a group this run didn't find. It stays at the end of the file.",
    );
    expect(discoverNotFoundMessage(2)).toBe(
      "2 of those decisions are for groups this run didn't find. They stay at the end of the file.",
    );
  });

  it("words the next step and the time", () => {
    expect(discoverNextMessage()).toBe(
      "Next: open the file and write accept or reject for each group.",
    );
    expect(discoverTookMessage(1234)).toBe("Took 1.2 s.");
    expect(discoverTookMessage(40)).toBe("Took 0.0 s.");
  });

  it("words what was read from a repo", () => {
    expect(repoReadMessage("docs", 1727, 0)).toBe("docs: read 1,727 docs.");
    expect(repoReadMessage("docs", 10, 3)).toBe(
      "docs: read 10 docs, skipped 3.",
    );
    expect(repoTruncatedMessage("docs")).toBe(
      "docs: some words were not counted because the repo is very large.",
    );
  });

  it("words the same-repo note and the review file problems", () => {
    expect(sameRepoMessage("docs/a", "docs")).toBe(
      "docs/a is in the same repo as docs, so Tulis reads it once.",
    );
    expect(reviewFileProblemsMessage("r.yaml")).toBe(
      "The review file at r.yaml has problems, so Tulis left it as it is:",
    );
    expect(reviewFileProblemLine({ line: 1200, message: "Bad." })).toBe(
      "  Line 1,200: Bad.",
    );
    expect(reviewFileProblemLine({ message: "Bad." })).toBe("  Bad.");
    expect(reviewFileErrorMessage("r.yaml", "It is a link.")).toBe(
      "Tulis could not use the review file at r.yaml: It is a link.",
    );
  });

  it("maps a review file error to its reason", () => {
    expect(
      errorMessage(new DiscoverReviewFileError("r.yaml", "It is a link.")),
    ).toBe("Tulis could not use the review file at r.yaml: It is a link.");
  });

  it("shows every repo-derived or typed value safely", () => {
    const messages = [
      reviewFileProblemsMessage(HOSTILE),
      reviewFileProblemLine({ line: 1, message: HOSTILE }),
      reviewFileErrorMessage(HOSTILE, HOSTILE),
      sameRepoMessage(HOSTILE, HOSTILE),
      repoReadMessage(HOSTILE, 1, 1),
      repoTruncatedMessage(HOSTILE),
      discoverSavedMessage(HOSTILE, 1),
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
  } as const;

  it("shows the status line", () => {
    expect(historyStatusMessage()).toBe("Reading the history of edits");
  });

  it("reads a first pass with both kinds of swaps", () => {
    expect(historyReadMessage(READ, 1250)).toBe(
      "Tulis read 1,200 commits of history. Editors swapped one word for another 5 times in your word groups, and 3 other word swaps showed up. Took 1.3 s.",
    );
  });

  it("adds the limit part", () => {
    expect(historyReadMessage({ ...READ, reachedLimit: true }, 0)).toBe(
      "Tulis read 1,200 commits of history (the newest; older ones aren't read). Editors swapped one word for another 5 times in your word groups, and 3 other word swaps showed up. Took 0.0 s.",
    );
  });

  it("writes singulars", () => {
    expect(
      historyReadMessage(
        { ...READ, commitsListed: 1, groupSwaps: 1, otherPairs: 1 },
        0,
      ),
    ).toBe(
      "Tulis read 1 commit of history. Editors swapped one word for another 1 time in your word groups, and 1 other word swap showed up. Took 0.0 s.",
    );
    expect(
      historyReadMessage(
        {
          ...READ,
          continued: true,
          commitsListed: 1,
          groupSwaps: 0,
          otherPairs: 1,
        },
        0,
      ),
    ).toBe(
      "Tulis read 1 new commit of history. 1 word swap showed up outside your word groups. Took 0.0 s.",
    );
  });

  it("covers the other swap sentences", () => {
    expect(historyReadMessage({ ...READ, otherPairs: 0 }, 0)).toContain(
      "5 times in your word groups. Took",
    );
    expect(historyReadMessage({ ...READ, groupSwaps: 0 }, 0)).toContain(
      "3 word swaps showed up outside your word groups. Took",
    );
    expect(
      historyReadMessage({ ...READ, groupSwaps: 0, otherPairs: 0 }, 0),
    ).toContain("of history. No word swaps showed up. Took");
  });

  it("reads new commits on a continued pass", () => {
    expect(
      historyReadMessage(
        { ...READ, continued: true, commitsListed: 4, reachedLimit: true },
        0,
      ),
    ).toMatch(
      /^Tulis read 4 new commits of history \(the newest; older ones aren't read\)\. /,
    );
  });

  it("says the history is up to date", () => {
    expect(
      historyReadMessage({ ...READ, continued: true, commitsListed: 0 }, 900),
    ).toBe("The history is up to date.");
  });

  it("explains both skips", () => {
    expect(historySkippedMessage("shallow-clone")).toBe(
      "Tulis skipped the history of edits: this is a shallow clone, so past edits aren't in it. Run git fetch --unshallow to include them.",
    );
    expect(historySkippedMessage("partial-clone")).toBe(
      "Tulis skipped the history of edits: this is a partial clone, and reading old versions of docs would download them.",
    );
  });

  it("explains a failure and drops one trailing full stop", () => {
    const tail = "The index is saved and nothing else is affected.";
    expect(historyFailedMessage(new Error("git broke."))).toBe(
      `Tulis couldn't read the history of edits (git broke). ${tail}`,
    );
    expect(historyFailedMessage(new Error("git broke..."))).toBe(
      `Tulis couldn't read the history of edits (git broke..). ${tail}`,
    );
    expect(historyFailedMessage("nope")).toBe(
      `Tulis couldn't read the history of edits (something unexpected went wrong). ${tail}`,
    );
    for (const empty of ["", ".", " "]) {
      expect(historyFailedMessage(new Error(empty))).toBe(
        `Tulis couldn't read the history of edits (something unexpected went wrong). ${tail}`,
      );
    }
  });

  it("cuts a long message to 300 characters", () => {
    const line = historyFailedMessage(new Error("x".repeat(1000)));
    expect(line).not.toContain("x".repeat(301));
    expect(line).toContain(`(${"x".repeat(300)}`);
  });

  it("makes control characters safe", () => {
    const line = historyFailedMessage(new Error("a\u001b[31m\nb\u202ec"));
    expect(line).not.toContain("\u001b");
    expect(line).not.toContain("\n");
    expect(line).not.toContain("\u202e");
  });
});

describe("pendingFailedMessage", () => {
  const tail = "The index is saved and nothing else is affected.";

  it("explains a failure and drops one trailing full stop", () => {
    expect(pendingFailedMessage(new Error("The cache is locked."))).toBe(
      `Tulis couldn't save the suggested word groups (The cache is locked). ${tail}`,
    );
    expect(pendingFailedMessage(new Error("git broke..."))).toBe(
      `Tulis couldn't save the suggested word groups (git broke..). ${tail}`,
    );
  });

  it("uses the same fallback reason as the history line", () => {
    for (const bad of ["nope", new Error(""), new Error("."), new Error(" ")]) {
      expect(pendingFailedMessage(bad)).toBe(
        `Tulis couldn't save the suggested word groups (something unexpected went wrong). ${tail}`,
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

describe("checkHowSureMessage", () => {
  const strong: Confidence = { score: 0.9, level: "strong", inputs: [] };
  const hint: Confidence = { score: 0.5, level: "hint", inputs: [] };
  const fix = (commits: number): HistoryFix => ({
    from: "login",
    to: "log in",
    commits,
  });

  it("says Strong or Hint, aligned with the other lines", () => {
    expect(checkHowSureMessage(strong, "term.sign-in")).toBe(
      "   How sure:     Strong",
    );
    expect(checkHowSureMessage(hint, "term.sign-in")).toBe(
      "   How sure:     Hint",
    );
  });

  it("names the edit editors made, with 1 commit and many commits", () => {
    expect(
      checkHowSureMessage({ ...strong, historyFix: fix(4) }, "term.sign-in"),
    ).toBe(
      '   How sure:     Strong. Editors changed "login" to "log in" in 4 commits.',
    );
    expect(
      checkHowSureMessage({ ...hint, historyFix: fix(1) }, "term.sign-in"),
    ).toBe(
      '   How sure:     Hint. Editors changed "login" to "log in" in 1 commit.',
    );
    expect(
      checkHowSureMessage({ ...hint, historyFix: fix(1500) }, "term.sign-in"),
    ).toContain("in 1,500 commits.");
  });

  it("adds the team's dismissals, with and without an edit", () => {
    const withDismissals = (count: number): Confidence => ({
      ...hint,
      dismissals: count,
    });
    expect(checkHowSureMessage(withDismissals(3), "term.sign-in")).toBe(
      "   How sure:     Hint. Your team dismissed this 3 times.",
    );
    expect(checkHowSureMessage(withDismissals(1), "term.sign-in")).toBe(
      "   How sure:     Hint. Your team dismissed this 1 time.",
    );
    expect(checkHowSureMessage(withDismissals(1200), "term.sign-in")).toBe(
      "   How sure:     Hint. Your team dismissed this 1,200 times.",
    );
    expect(
      checkHowSureMessage(
        { ...withDismissals(3), historyFix: fix(4) },
        "term.sign-in",
      ),
    ).toBe(
      '   How sure:     Hint. Editors changed "login" to "log in" in 4 commits. Your team dismissed this 3 times.',
    );
    expect(
      checkHowSureMessage(
        { ...withDismissals(1200), historyFix: fix(1) },
        "term.sign-in",
      ),
    ).toBe(
      '   How sure:     Hint. Editors changed "login" to "log in" in 1 commit. Your team dismissed this 1,200 times.',
    );
    expect(
      checkHowSureMessage({ ...strong, dismissals: 2 }, "term.sign-in"),
    ).toBe("   How sure:     Strong. Your team dismissed this 2 times.");
  });

  it("leaves the line as it was for no dismissals", () => {
    expect(
      checkHowSureMessage({ ...hint, dismissals: 0 }, "term.sign-in"),
    ).toBe("   How sure:     Hint");
    expect(
      checkHowSureMessage(
        { ...strong, historyFix: fix(4), dismissals: 0 },
        "term.sign-in",
      ),
    ).toBe(
      '   How sure:     Strong. Editors changed "login" to "log in" in 4 commits.',
    );
  });

  it("makes the words safe on one line, like the House style line", () => {
    const line = checkHowSureMessage(
      {
        ...strong,
        historyFix: { from: HOSTILE, to: `x${HOSTILE}`, commits: 2 },
      },
      "term.sign-in",
    );
    expect(line).not.toContain(ESC);
    expect(line).not.toContain(BIDI);
    expect(line).not.toContain("\n");
    expect(line).toBe(
      `   How sure:     Strong. Editors changed "${HOSTILE_SAFE}" to "x${HOSTILE_SAFE}" in 2 commits.`,
    );
  });
});

describe("messages about --base", () => {
  it("says why the name can't be used", () => {
    expect(baseCommitErrorMessage("bad-name", "a..b")).toBe(
      `"a..b" isn't a commit or branch name Tulis accepts. Use a commit ID or a branch name, for example --base origin/main.`,
    );
    expect(baseCommitErrorMessage("not-found", "nope")).toBe(
      `Tulis can't find the commit or branch "nope" in this clone. If the clone has only part of the history, fetch that commit first.`,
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

  it("names no branch split for the compared version", () => {
    const say = (
      reason: Parameters<typeof wholePageFallbackMessage>[0],
    ): string => wholePageFallbackMessage(reason, "main", "a.md", true);
    expect(say("base-not-a-file")).toBe(
      "In the version Tulis compared with, a.md wasn't a normal file, so Tulis checked the whole page.",
    );
    expect(say("base-too-large")).toBe(
      "The version of a.md Tulis compared with is over the size limit, so Tulis checked the whole page.",
    );
    expect(say("base-missing-object")).toBe(
      "This clone doesn't have the version of a.md to compare with, so Tulis checked the whole page. A partial clone may not have downloaded it.",
    );
    expect(say("too-many-changes")).toBe(
      wholePageFallbackMessage("too-many-changes", "main", "a.md", false),
    );
  });
});

describe("messages about a run of several pages", () => {
  it("counts the pages and the places", () => {
    expect(checkSummaryMessage(2, 0, 0)).toBe(
      "Tulis checked 2 pages and found nothing that differs from your house style.",
    );
    expect(checkSummaryMessage(1, 1, 1)).toBe(
      "Tulis checked 1 page and found 1 place that differs from your house style. 1 page wasn't checked.",
    );
    expect(checkSummaryMessage(0, 0, 2)).toBe(
      "Tulis checked no pages. 2 pages weren't checked.",
    );
    expect(checkSummaryMessage(0, 0, 1)).toBe(
      "Tulis checked no pages. 1 page wasn't checked.",
    );
    expect(checkSummaryMessage(3, 4, 2)).toBe(
      "Tulis checked 3 pages and found 4 places that differ from your house style. 2 pages weren't checked.",
    );
  });

  it("starts a page's line with its path, made safe", () => {
    const page = `a${String.fromCodePoint(0x1b)}\n.md`;
    expect(pageLineMessage(page, "Line 1: x")).toBe("a??.md: Line 1: x");
  });

  it("says why examples may not be the newest, with a safe branch name", () => {
    expect(evidenceHistoryMessage("limited", "main")).toBe(
      "Tulis ran out of time reading the history of main, so some examples may not come from your newest docs.",
    );
    expect(evidenceHistoryMessage("unavailable", "main")).toBe(
      "Tulis couldn't read the history of main, so the examples are picked by folder, not by how recent they are.",
    );
    const branch = `a${String.fromCodePoint(0x1b)}\nb`;
    for (const status of ["limited", "unavailable"] as const) {
      expect(evidenceHistoryMessage(status, branch)).toContain("of a??b,");
    }
  });

  it("says what a shallow clone costs", () => {
    expect(shallowCloneMessage()).toBe(
      "This is a shallow clone, so Tulis couldn't use past edits or tell which docs are newer. Fetch the full history for surer results (fetch-depth: 0 in GitHub Actions).",
    );
  });
});
