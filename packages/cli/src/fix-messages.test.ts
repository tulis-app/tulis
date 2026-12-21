import { describe, expect, it } from "vitest";
import type { FixHunk } from "@tulis/pena";
import {
  fixArgumentText,
  fixCanFixMessage,
  fixChangedMessage,
  fixDiffLines,
  fixDoneMessage,
  fixHowToSaveLines,
  fixHunkHeader,
  fixLeftMessage,
  fixNotUtf8Message,
  fixNothingMessage,
  fixTookMessage,
} from "./fix-messages.js";

const ESC = String.fromCodePoint(0x1b);
const RLO = String.fromCodePoint(0x202e);

function hunk(
  beforeStart: number,
  before: string[],
  after: string[],
  afterStart = beforeStart,
): FixHunk {
  return { beforeStart, before, afterStart, after };
}

function hasUnsafe(text: string): boolean {
  for (const character of text) {
    if (character === ESC || character === RLO) return true;
  }
  return false;
}

describe("fix messages", () => {
  it("says how many places it can fix, one and many", () => {
    expect(fixCanFixMessage(1, "docs/a.md")).toBe(
      "Tulis can fix 1 place in docs/a.md.",
    );
    expect(fixCanFixMessage(2, "docs/a.md")).toBe(
      "Tulis can fix 2 places in docs/a.md.",
    );
    expect(fixCanFixMessage(1234, "a.md")).toBe(
      "Tulis can fix 1,234 places in a.md.",
    );
  });

  it("says how many places it fixed, one and many", () => {
    expect(fixDoneMessage(1, "a.md")).toBe("Tulis fixed 1 place in a.md.");
    expect(fixDoneMessage(3, "a.md")).toBe("Tulis fixed 3 places in a.md.");
  });

  it("says when there is nothing to fix", () => {
    expect(fixNothingMessage("a.md")).toBe(
      "Tulis found nothing to fix in a.md.",
    );
  });

  it("writes the hunk headers", () => {
    expect(fixHunkHeader(hunk(40, ["a"], ["b"]))).toBe("@@ line 40 @@");
    expect(fixHunkHeader(hunk(52, ["a", "b"], ["c"]))).toBe(
      "@@ lines 52 to 53 @@",
    );
    expect(fixHunkHeader(hunk(10, [], ["x"]))).toBe("@@ after line 9 @@");
    expect(fixHunkHeader(hunk(1, [], ["x"]))).toBe("@@ at the start @@");
    expect(fixHunkHeader(hunk(2, [], ["x"]))).toBe("@@ after line 1 @@");
  });

  it("lays out the diff", () => {
    expect(
      fixDiffLines("docs/a.md", [
        hunk(
          40,
          ["To login, open the portal."],
          ["To log in, open the portal."],
        ),
        hunk(52, ["old one", "old two"], ["new"]),
      ]),
    ).toEqual([
      "--- docs/a.md",
      "+++ docs/a.md (fixed)",
      "@@ line 40 @@",
      "-To login, open the portal.",
      "+To log in, open the portal.",
      "@@ lines 52 to 53 @@",
      "-old one",
      "-old two",
      "+new",
    ]);
  });

  it("makes terminal codes and bidi characters in a diff line and the path safe", () => {
    const lines = fixDiffLines(`d${ESC}[31m${RLO}.md`, [
      hunk(1, [`a${ESC}[2Jb${RLO}`], [`c${ESC}d`]),
    ]);
    for (const line of lines) expect(hasUnsafe(line)).toBe(false);
    expect(lines.join("\n")).toContain("-a");
  });

  it("cuts a very long diff line", () => {
    const [, , , removed] = fixDiffLines("a.md", [
      hunk(1, ["x".repeat(5000)], ["y"]),
    ]);
    expect(removed?.length).toBeLessThan(2100);
  });

  it("leaves a plain argument as typed and quotes any other", () => {
    expect(fixArgumentText("docs/a_b-c.md")).toBe("docs/a_b-c.md");
    expect(fixArgumentText("docs\\a.md")).toBe("docs\\a.md");
    expect(fixArgumentText("my docs/a.md")).toBe('"my docs/a.md"');
    expect(fixArgumentText("a&b.md")).toBe('"a&b.md"');
    const accent = String.fromCodePoint(0xe9);
    expect(fixArgumentText(`${accent}.md`)).toBe(`"${accent}.md"`);
    expect(fixArgumentText("")).toBe("");
  });

  it("makes the argument safe before quoting it", () => {
    const text = fixArgumentText(`a${ESC}[31m${RLO}.md`);
    expect(hasUnsafe(text)).toBe(false);
    expect(text.startsWith('"')).toBe(true);
  });

  it("keeps a long diff line whole up to 2000 characters", () => {
    const long = "x".repeat(1500);
    expect(
      fixDiffLines("a.md", [
        { beforeStart: 1, before: [long], afterStart: 1, after: ["y"] },
      ])[3],
    ).toBe(`-${long}`);
  });

  it("tells how to save the fixes, carrying --scope file", () => {
    expect(fixHowToSaveLines("docs/a.md", false)).toEqual([
      "Nothing has changed yet. To make these changes, run:",
      "  tulis fix docs/a.md --write",
    ]);
    expect(fixHowToSaveLines("my a.md", true)[1]).toBe(
      '  tulis fix "my a.md" --scope file --write',
    );
  });

  it("puts options first and -- before a page name that starts with a dash", () => {
    expect(fixHowToSaveLines("--write.md", false)[1]).toBe(
      "  tulis fix --write -- --write.md",
    );
    expect(fixHowToSaveLines("-a.md", true)[1]).toBe(
      "  tulis fix --scope file --write -- -a.md",
    );
    expect(fixLeftMessage(1, "--write.md", false)).toBe(
      "1 other place needs a person: run tulis check -- --write.md to see it.",
    );
    expect(fixLeftMessage(2, "--write.md", true)).toBe(
      "2 other places need a person: run tulis check --scope file -- --write.md to see them.",
    );
    expect(fixLeftMessage(1, "a-b.md", false)).toBe(
      "1 other place needs a person: run tulis check a-b.md to see it.",
    );
  });

  it("tells about the other places, one and many", () => {
    expect(fixLeftMessage(0, "a.md", false)).toBeUndefined();
    expect(fixLeftMessage(1, "a.md", false)).toBe(
      "1 other place needs a person: run tulis check a.md to see it.",
    );
    expect(fixLeftMessage(3, "a.md", true)).toBe(
      "3 other places need a person: run tulis check a.md --scope file to see them.",
    );
    expect(fixLeftMessage(1, "a b.md", true)).toBe(
      '1 other place needs a person: run tulis check "a b.md" --scope file to see it.',
    );
  });

  it("writes the took line", () => {
    expect(
      fixTookMessage(
        { branch: "main", ref: "refs/heads/main", commit: "9f2c1e4aaaa" },
        600,
      ),
    ).toBe("Took 0.6 s (commit 9f2c1e4).");
  });

  it("explains a refused save and makes the path safe", () => {
    expect(fixChangedMessage("a.md")).toBe(
      "Tulis didn't save a.md because it changed while Tulis was checking it. Run the command again.",
    );
    expect(fixNotUtf8Message("a.md")).toBe(
      "Tulis didn't save a.md because it has characters that aren't valid UTF-8, and saving would change them. Fix the page by hand, or save it as UTF-8 first.",
    );
    const bad = `a${ESC}${RLO}.md`;
    expect(hasUnsafe(fixChangedMessage(bad))).toBe(false);
    expect(hasUnsafe(fixNotUtf8Message(bad))).toBe(false);
    expect(hasUnsafe(fixDoneMessage(1, bad))).toBe(false);
    expect(hasUnsafe(fixNothingMessage(bad))).toBe(false);
    expect(hasUnsafe(fixCanFixMessage(1, bad))).toBe(false);
  });
});
