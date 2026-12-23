import type { DetectedSetup } from "@tulis/pena";
import { describe, expect, it } from "vitest";
import {
  cleanedMessage,
  setupNotSavedMessage,
  setupSavedLines,
} from "./setup-messages.js";

const ESC = String.fromCodePoint(0x1b);
const BIDI = String.fromCodePoint(0x202e);

function setup(changes: Partial<DetectedSetup> = {}): DetectedSetup {
  return {
    prodRef: {
      branch: "main",
      ref: "refs/heads/main",
      commit: "0".repeat(40),
      source: "local",
    },
    docsFolder: "content/en/docs",
    docCount: 1727,
    leftOut: 809,
    leftOutMostly: { folder: "content/en/blog", all: false },
    docTypes: {
      from: "frontmatter",
      key: "content_type",
      types: ["feature_gate", "concept", "task", "a", "b", "c", "d", "e"].map(
        (type) => ({ type, docs: 1 }),
      ),
    },
    ...changes,
  };
}

function lineFor(label: string, changes: Partial<DetectedSetup>) {
  return setupSavedLines(setup(changes)).find((line) =>
    line.startsWith(`  ${label}`),
  );
}

describe("setupSavedLines", () => {
  it("prints what was chosen", () => {
    expect(setupSavedLines(setup())).toEqual([
      "Saved .tulis/config.yaml",
      "",
      "  Prod branch   main",
      "  Docs folder   content/en/docs (1,727 pages)",
      "  Left out      809 pages, most in content/en/blog",
      "  Doc types     from content_type: feature_gate, concept, task + 5 more",
      "",
      "Wrong? Edit .tulis/config.yaml. Next: tulis report",
    ]);
  });

  it("says whole repo, and drops the left-out line", () => {
    const changes = { docsFolder: undefined, docCount: 12, leftOut: 0 };
    expect(lineFor("Docs folder", changes)).toBe(
      "  Docs folder   whole repo (12 pages)",
    );
    expect(lineFor("Left out", changes)).toBeUndefined();
  });

  it("words one page and where the left-out pages are", () => {
    expect(lineFor("Docs folder", { docCount: 1 })).toContain("(1 page)");
    expect(
      lineFor("Left out", {
        leftOut: 1,
        leftOutMostly: { folder: "spec", all: true },
      }),
    ).toBe("  Left out      1 page, in spec");
    expect(lineFor("Left out", { leftOutMostly: undefined })).toBe(
      "  Left out      809 pages",
    );
  });

  it("words types from folders, and none", () => {
    const types = ["reference", "tasks", "concepts"].map((type) => ({
      type,
      docs: 1,
    }));
    const folders = { from: "folders", key: undefined, types } as const;
    expect(lineFor("Doc types", { docTypes: folders })).toBe(
      "  Doc types     from folders: reference, tasks, concepts",
    );
    const none = { from: "none", key: undefined, types: [] } as const;
    expect(lineFor("Doc types", { docTypes: none })).toBe(
      "  Doc types     none found",
    );
  });

  it("cleans every name from the repo", () => {
    const bad = `a${ESC}${BIDI}\nb`;
    const text = setupSavedLines(
      setup({
        prodRef: { ...setup().prodRef, branch: bad },
        docsFolder: bad,
        leftOutMostly: { folder: bad, all: true },
        docTypes: {
          from: "folders",
          key: undefined,
          types: [{ type: bad, docs: 1 }],
        },
      }),
    ).join("|");
    expect(text).not.toContain(ESC);
    expect(text).not.toContain(BIDI);
    expect(text).not.toContain("\n");
    expect(text.split("a???b")).toHaveLength(5);

    const types = [{ type: "task", docs: 1 }];
    const keyed = { from: "frontmatter", key: bad, types } as const;
    expect(lineFor("Doc types", { docTypes: keyed })).toBe(
      "  Doc types     from a???b: task",
    );
  });
});

describe("setupNotSavedMessage", () => {
  it.each(["No room.", "No room"])("ends with one full stop (%s)", (reason) => {
    expect(setupNotSavedMessage(reason)).toBe(
      "Not saved: can't write .tulis/config.yaml (No room).",
    );
  });
});

it("cleans the reason a file was not saved", () => {
  expect(setupNotSavedMessage(`a${ESC}${BIDI}\nb.`)).toBe(
    "Not saved: can't write .tulis/config.yaml (a???b).",
  );
});

describe("cleanedMessage", () => {
  it.each([
    [true, false, true, false, "Cleared the cache. Your stats are kept."],
    [true, false, false, false, "Cleared the cache."],
    [true, true, false, true, "Cleared the cache and your stats."],
    [true, false, false, true, "Cleared the cache."],
    [false, true, false, true, "Cleared your stats."],
    [false, false, false, false, "Nothing to clear."],
    [false, false, false, true, "Nothing to clear."],
    [false, false, true, false, "Nothing to clear. Your stats are kept."],
  ])(
    "cache %s, stats %s, kept %s, all %s",
    (cache, stats, statsKept, all, message) => {
      expect(cleanedMessage({ cache, stats, statsKept }, all)).toBe(message);
    },
  );
});
