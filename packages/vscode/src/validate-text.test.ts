import { describe, expect, it } from "vitest";
import {
  CHECKING_STATUS,
  LEARNING_STATUS,
  NO_PAGE_MESSAGE,
  OPEN_FOLDER_MESSAGE,
  PAUSED_MESSAGE,
  SAVE_FIRST_MESSAGE,
  SHOW_LOG,
  STATUS_TOOLTIP,
  checkFailedLine,
  failedMessage,
  formatSize,
  notCheckedMessage,
  resultStatus,
} from "./validate-text.js";
import type {
  FolderProblem,
  NotCheckedReason,
  PageFlag,
} from "./worker/messages.js";

/** This many flags of each level. */
function flags(strong: number, hints: number): PageFlag[] {
  const place = { line: 0, character: 0 };
  const flag = (level: PageFlag["level"]): PageFlag => ({
    level,
    start: place,
    end: { line: 0, character: 1 },
  });
  return [
    ...Array.from({ length: strong }, () => flag("strong")),
    ...Array.from({ length: hints }, () => flag("hint")),
  ];
}

describe("the fixed words", () => {
  it("are as written", () => {
    expect([
      LEARNING_STATUS,
      CHECKING_STATUS,
      STATUS_TOOLTIP,
      PAUSED_MESSAGE,
      NO_PAGE_MESSAGE,
      SAVE_FIRST_MESSAGE,
      OPEN_FOLDER_MESSAGE,
      SHOW_LOG,
    ]).toEqual([
      "Tulis: learning your house style...",
      "Tulis: checking...",
      "Check this page again",
      "Tulis is paused until you trust this folder.",
      "Open a Markdown or MDX page first, then run Validate.",
      "Not checked: save the page first.",
      "Not checked: open the folder this page is in first.",
      "Show Log",
    ]);
  });
});

describe("resultStatus", () => {
  it.each([
    [5, 3, "Tulis: 8 flags (5 strong, 3 hints)"],
    [1, 0, "Tulis: 1 flag (1 strong)"],
    [0, 2, "Tulis: 2 flags (2 hints)"],
    [0, 1, "Tulis: 1 flag (1 hint)"],
    [1500, 2000, "Tulis: 3,500 flags (1,500 strong, 2,000 hints)"],
  ])("counts %d strong and %d hints", (strong, hints, text) => {
    expect(resultStatus(flags(strong, hints), "changed", true)).toBe(text);
    expect(resultStatus(flags(strong, hints), "all", true)).toBe(text);
  });

  it("says where nothing was found", () => {
    expect(resultStatus([], "changed", false)).toBe(
      "Tulis: no flags on the lines you changed",
    );
    expect(resultStatus([], "all", false)).toBe("Tulis: no flags on this page");
  });

  it("says that none are left once typing dropped them all", () => {
    expect(resultStatus([], "changed", true)).toBe("Tulis: no flags left");
    expect(resultStatus([], "all", true)).toBe("Tulis: no flags left");
  });
});

describe("notCheckedMessage", () => {
  it.each<[NotCheckedReason, string]>([
    [{ kind: "not-markdown" }, "Not checked: not a Markdown page."],
    [{ kind: "missing" }, "Not checked: save the page first."],
    [
      { kind: "not-in-docs-set" },
      "Not checked: outside your docs set (include and exclude in .tulis/config.yaml).",
    ],
    [
      { kind: "too-large", size: 1_258_291, limit: 1_048_576 },
      "Not checked: 1.2 MB, over the 1 MB limit (maxFileSize in .tulis/config.yaml).",
    ],
    [{ kind: "non-english" }, "Not checked: doesn't look like English."],
    [{ kind: "invalid-mdx", line: 12 }, "Not checked: MDX error on line 12."],
    [{ kind: "invalid-mdx", line: undefined }, "Not checked: MDX error."],
    [{ kind: "too-deep" }, "Not checked: Markdown nested too deeply."],
    [{ kind: "unreadable" }, "Not checked: can't be read."],
    [{ kind: "time-limit" }, "Not checked: took too long to read."],
    [
      { kind: "link" },
      "Not checked: the page is a link or in a linked folder.",
    ],
    [{ kind: "outside-repo" }, "Not checked: outside this repo."],
    [{ kind: "bad-name" }, "Not checked: unsafe characters in its name."],
  ])("explains %j", (reason, text) => {
    expect(notCheckedMessage(reason)).toBe(text);
  });
});

describe("failedMessage", () => {
  it.each<[FolderProblem, string]>([
    [
      "not-a-repo",
      "Not checked: this folder isn't a git repo, so there are no docs to learn from.",
    ],
    [
      "no-git",
      "Not checked: Tulis needs Git 2.25 or later and couldn't use one.",
    ],
    ["no-prod-branch", "Not checked: couldn't find the main branch."],
    [
      "team-file",
      'Not checked: a file in .tulis needs fixing. Run "tulis index" in a terminal to see what\'s wrong.',
    ],
    ["other", "Not checked: something went wrong. See the Tulis log."],
  ])("explains %s", (problem, text) => {
    expect(failedMessage(problem)).toBe(text);
  });
});

// The same examples as the command line's sizes.
describe("formatSize", () => {
  it("shows bytes under 1,024", () => {
    expect(formatSize(0)).toBe("0 bytes");
    expect(formatSize(1)).toBe("1 byte");
    expect(formatSize(512)).toBe("512 bytes");
    expect(formatSize(1023)).toBe("1,023 bytes");
  });

  it("shows KB under 1 MiB with one decimal and no trailing .0", () => {
    expect(formatSize(1024)).toBe("1 KB");
    expect(formatSize(12800)).toBe("12.5 KB");
    expect(formatSize(1536)).toBe("1.5 KB");
  });

  it("moves to MB when KB would round to 1,024", () => {
    expect(formatSize(1024 * 1024 - 1)).toBe("1 MB");
    expect(formatSize(1024 * 1024 - 1024)).toBe("1,023 KB");
  });

  it("shows MB from 1 MiB", () => {
    expect(formatSize(1024 * 1024)).toBe("1 MB");
    expect(formatSize(Math.round(2.3 * 1024 * 1024))).toBe("2.3 MB");
    expect(formatSize(Math.round(2.35 * 1024 * 1024))).toBe("2.4 MB");
  });
});

describe("checkFailedLine", () => {
  it("names the folder and the kind of error", () => {
    expect(checkFailedLine("docs", "TypeError")).toBe(
      "docs: couldn't check a page (TypeError).",
    );
    expect(checkFailedLine("docs", undefined)).toBe(
      "docs: couldn't check a page.",
    );
  });

  it("keeps the folder's name to one line", () => {
    expect(checkFailedLine("two\nlines", undefined)).toBe(
      "two lines: couldn't check a page.",
    );
  });
});
