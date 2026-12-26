import { describe, expect, it } from "vitest";
import { folderName, outcomeLine } from "./log-text.js";
import type { FolderProblem } from "./worker/messages.js";

describe("folderName", () => {
  // Built from numbers, so that no invisible character sits in this file.
  const bidi = [0x061c, 0x200e, 0x200f, 0x202a, 0x202e, 0x2066, 0x2069];
  const breaks = [0x00, 0x09, 0x0a, 0x0d, 0x1b, 0x7f, 0x85, 0x2028, 0x2029];

  it.each(breaks)("turns character %i into a space", (code) => {
    expect(folderName(`a${String.fromCodePoint(code)}b`)).toBe("a b");
  });

  it("turns a Windows line ending into one space", () => {
    expect(folderName("a\r\nb")).toBe("a b");
  });

  it.each(bidi)("drops direction character %i", (code) => {
    expect(folderName(`a${String.fromCodePoint(code)}b`)).toBe("ab");
  });

  it("keeps a name of 100 characters and cuts a longer one", () => {
    expect(folderName("x".repeat(100))).toBe("x".repeat(100));
    expect(folderName("x".repeat(101))).toBe("x".repeat(100));
  });

  it("never cuts a character in half", () => {
    const wide = String.fromCodePoint(0x1f4c4);
    expect(folderName("x".repeat(99) + wide + wide)).toBe(
      "x".repeat(99) + wide,
    );
  });
});

describe("outcomeLine", () => {
  it.each([
    [0, 40, "learned from 0 docs in 0.0 s."],
    [1, 1000, "learned from 1 doc in 1.0 s."],
    [240, 1234, "learned from 240 docs in 1.2 s."],
    [1200, 65_000, "learned from 1,200 docs in 65.0 s."],
  ])("says how many docs: %i", (docs, ms, text) => {
    expect(
      outcomeLine("site", {
        kind: "indexed",
        docs,
        conventions: 0,
        ms,
        tooFewDocs: undefined,
        shallow: false,
      }),
    ).toEqual({
      level: "info",
      text: `site: ${text}`,
    });
  });

  it.each<[FolderProblem, string | undefined, "info" | "warn", string]>([
    [
      "not-a-repo",
      undefined,
      "info",
      "not a git repo, so there are no docs to learn from.",
    ],
    [
      "no-git",
      undefined,
      "warn",
      "Tulis needs Git 2.25 or later and couldn't use one.",
    ],
    ["no-prod-branch", undefined, "warn", "couldn't find the main branch."],
    ["folder-gone", undefined, "warn", "the folder was moved or deleted."],
    ["no-branches", undefined, "warn", "no branches yet."],
    [
      "team-file",
      undefined,
      "warn",
      'a file in .tulis needs fixing. Run "tulis index" in a terminal to see what\'s wrong.',
    ],
    [
      "other",
      "TypeError",
      "warn",
      "couldn't learn from this folder (TypeError).",
    ],
    ["other", undefined, "warn", "couldn't learn from this folder."],
  ])("explains %s (%s)", (problem, errorName, level, text) => {
    expect(outcomeLine("a\nb", { kind: "failed", problem, errorName })).toEqual(
      { level, text: `a b: ${text}` },
    );
  });
});
