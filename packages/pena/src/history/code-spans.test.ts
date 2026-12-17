import { describe, expect, it } from "vitest";
import { findCodeRanges, isInCode } from "./code-spans.js";

/** The text each range covers, to read the answers easily. */
function covered(text: string): string[] {
  return findCodeRanges(text).map((range) =>
    text.slice(range.start, range.end),
  );
}

describe("findCodeRanges: fenced blocks", () => {
  it("finds a backtick fence, fence lines included", () => {
    const text = "Before\n```js\nlet a = 1;\n```\nAfter";
    expect(covered(text)).toEqual(["```js\nlet a = 1;\n```"]);
  });

  it("finds a tilde fence", () => {
    expect(covered("a\n~~~\ncode\n~~~\nb")).toEqual(["~~~\ncode\n~~~"]);
  });

  it("closes a fence with a longer closing fence", () => {
    expect(covered("```\ncode\n`````\nafter")).toEqual(["```\ncode\n`````"]);
  });

  it("does not close a fence with a shorter one", () => {
    expect(covered("````\ncode\n```\nmore\n````\nafter")).toEqual([
      "````\ncode\n```\nmore\n````",
    ]);
  });

  it("does not close a fence of one kind with the other", () => {
    expect(covered("```\ncode\n~~~\nmore\n```\nafter")).toEqual([
      "```\ncode\n~~~\nmore\n```",
    ]);
  });

  it("does not close a fence with a line that has text after the marks", () => {
    expect(covered("```\ncode\n``` text\nmore\n```\nafter")).toEqual([
      "```\ncode\n``` text\nmore\n```",
    ]);
  });

  it("finds a fence inside a quote", () => {
    const text = "> ```\n> code\n> ```\nafter";
    expect(covered(text)).toEqual(["> ```\n> code\n> ```"]);
  });

  it("finds a fence inside an indented list item", () => {
    const text =
      "1. Step\n\n        ```sh\n        run it\n        ```\n2. Next";
    expect(covered(text)).toEqual([
      "        ```sh\n        run it\n        ```",
    ]);
  });

  it("does not open a backtick fence with a backtick in the info string", () => {
    const text = "```js `x`\nplain\nmore";
    expect(covered(text)).toEqual(["`x`"]);
  });

  it("opens a tilde fence even with a backtick in the info string", () => {
    expect(covered("~~~ a`b\ncode\n~~~")).toEqual(["~~~ a`b\ncode\n~~~"]);
  });

  it("runs an unclosed fence to the end of the text", () => {
    expect(covered("a\n```\ncode\nmore")).toEqual(["```\ncode\nmore"]);
  });

  it("keeps inline backticks inside a fenced block as one range", () => {
    const text = "```\nuse `a` and `b`\n```\nthen `c`";
    expect(covered(text)).toEqual(["```\nuse `a` and `b`\n```", "`c`"]);
  });

  it("does not open a fence with fewer than 3 marks", () => {
    expect(covered("``\ncode\n``")).toEqual([]);
  });
});

describe("findCodeRanges: inline code", () => {
  it("finds a span of 1 backtick", () => {
    expect(covered("Run `npm install` now.")).toEqual(["`npm install`"]);
  });

  it("finds a span of 2 backticks holding a single backtick", () => {
    expect(covered("Use ``a ` b`` here.")).toEqual(["``a ` b``"]);
  });

  it("does not close a span with a run of a different length", () => {
    expect(covered("a ``b` c")).toEqual([]);
  });

  it("closes a span only with the same length, skipping others", () => {
    expect(covered("a `b `` c` d")).toEqual(["`b `` c`"]);
  });

  it("treats an unclosed run as plain text and scans on", () => {
    expect(covered("a ``x `y` z")).toEqual(["`y`"]);
  });

  it("does not let a span cross a line break", () => {
    expect(covered("a `b\nc` d")).toEqual([]);
  });

  it("finds several spans on one line", () => {
    expect(covered("`a` b `c`")).toEqual(["`a`", "`c`"]);
  });

  it("finds nothing in text without backticks and in empty text", () => {
    expect(findCodeRanges("plain words")).toEqual([]);
    expect(findCodeRanges("")).toEqual([]);
  });

  it("returns ranges sorted and apart", () => {
    const ranges = findCodeRanges("`a`\n```\nx\n```\n`b` `c`");
    for (let i = 1; i < ranges.length; i += 1) {
      expect(ranges[i]?.start ?? 0).toBeGreaterThanOrEqual(
        ranges[i - 1]?.end ?? 0,
      );
    }
    expect(ranges).toHaveLength(4);
  });
});

describe("isInCode", () => {
  const ranges = [
    { start: 2, end: 5 },
    { start: 10, end: 12 },
  ];

  it("is true at the first character and false at the end of a range", () => {
    expect(isInCode(ranges, 2)).toBe(true);
    expect(isInCode(ranges, 4)).toBe(true);
    expect(isInCode(ranges, 5)).toBe(false);
    expect(isInCode(ranges, 1)).toBe(false);
  });

  it("checks every range", () => {
    expect(isInCode(ranges, 10)).toBe(true);
    expect(isInCode(ranges, 11)).toBe(true);
    expect(isInCode(ranges, 12)).toBe(false);
    expect(isInCode(ranges, 7)).toBe(false);
    expect(isInCode(ranges, 100)).toBe(false);
  });

  it("is false with no ranges", () => {
    expect(isInCode([], 0)).toBe(false);
  });
});
