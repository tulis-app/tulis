import { describe, expect, it } from "vitest";
import { fixDiffHunks } from "./fix-diff.js";

const BOM = String.fromCodePoint(0xfeff);

describe("fixDiffHunks", () => {
  it("gives one hunk for one changed line", () => {
    expect(fixDiffHunks("a\nlog in\nc\n", "a\nsign in\nc\n")).toEqual([
      { beforeStart: 2, before: ["log in"], afterStart: 2, after: ["sign in"] },
    ]);
  });

  it("gives two hunks for two separate changed lines", () => {
    const hunks = fixDiffHunks("a\nb\nc\nd\ne\n", "a\nB\nc\nD\ne\n");
    expect(hunks).toEqual([
      { beforeStart: 2, before: ["b"], afterStart: 2, after: ["B"] },
      { beforeStart: 4, before: ["d"], afterStart: 4, after: ["D"] },
    ]);
  });

  it("strips carriage returns", () => {
    expect(fixDiffHunks("a\r\nb\r\n", "a\r\nB\r\n")).toEqual([
      { beforeStart: 2, before: ["b"], afterStart: 2, after: ["B"] },
    ]);
  });

  it("handles a last line with no line ending", () => {
    expect(fixDiffHunks("a\nb", "a\nB")).toEqual([
      { beforeStart: 2, before: ["b"], afterStart: 2, after: ["B"] },
    ]);
  });

  it("leaves the byte order mark out of the first line", () => {
    expect(fixDiffHunks(`${BOM}log\nb\n`, `${BOM}sign\nb\n`)).toEqual([
      { beforeStart: 1, before: ["log"], afterStart: 1, after: ["sign"] },
    ]);
  });

  it("gives no hunks for equal text", () => {
    expect(fixDiffHunks("a\nb\n", "a\nb\n")).toEqual([]);
  });

  it("numbers an insertion by the line it goes before", () => {
    expect(fixDiffHunks("a\nc\n", "a\nb\nc\n")).toEqual([
      { beforeStart: 2, before: [], afterStart: 2, after: ["b"] },
    ]);
  });

  it("adds no empty line when only the final line ending changes", () => {
    expect(fixDiffHunks("a\nb", "a\nB\n")).toEqual([
      { beforeStart: 2, before: ["b"], afterStart: 2, after: ["B"] },
    ]);
  });
});
