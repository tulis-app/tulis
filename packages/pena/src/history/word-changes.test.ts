import { describe, expect, it } from "vitest";
import { MAX_CHANGE_CHARS } from "./history-model.js";
import {
  MAX_BLOCK_CHARS,
  MAX_LINE_EDITS,
  findWordChanges,
} from "./word-changes.js";

const BOM = String.fromCodePoint(0xfeff);

function changesOf(before: string, after: string) {
  const result = findWordChanges(before, after);
  if (result.kind !== "compared") {
    throw new Error("expected the texts to be compared");
  }
  return result;
}

describe("findWordChanges: replacements", () => {
  it("finds Login replaced by Log in", () => {
    expect(
      changesOf("Click Login to start.", "Click Log in to start."),
    ).toEqual({
      kind: "compared",
      changes: [{ before: "Login", after: "Log in", line: 1 }],
      dropped: 0,
    });
  });

  it("finds Select replaced by Click", () => {
    expect(
      changesOf("Select the button.", "Click the button.").changes,
    ).toEqual([{ before: "Select", after: "Click", line: 1 }]);
  });

  it("reports line 3 for a change on the third of five lines", () => {
    const result = changesOf("a\nb\nc\nd\ne\n", "a\nb\nC\nd\ne\n");
    expect(result.changes).toEqual([{ before: "c", after: "C", line: 3 }]);
  });

  it("gives changes in text order with their own lines", () => {
    const result = changesOf("p1 old\n\np2 old", "p1 new\n\np2 new");
    expect(result.changes).toEqual([
      { before: "old", after: "new", line: 1 },
      { before: "old", after: "new", line: 3 },
    ]);
  });

  it("counts lines in the new text when earlier lines were added", () => {
    const result = changesOf("a\nold\n", "x\ny\nz\nnew\n");
    expect(result.changes.map((change) => change.line)).toEqual([1]);
    const later = changesOf("keep\nold\n", "added\nkeep\nnew\n");
    expect(later.changes).toEqual([
      { before: "", after: "added", line: 1 },
      { before: "old", after: "new", line: 3 },
    ]);
  });

  it("joins a change across a line break", () => {
    expect(changesOf("log\nin", "login").changes).toEqual([
      { before: "log in", after: "login", line: 1 },
    ]);
  });

  it("gives the exact text diffWords gives for e-mail and email", () => {
    expect(changesOf("e-mail me", "email me").changes).toEqual([
      { before: "e-mail", after: "email", line: 1 },
    ]);
  });

  it("gives the exact text diffWords gives for set up and setup", () => {
    expect(changesOf("set up now", "setup now").changes).toEqual([
      { before: "set up", after: "setup", line: 1 },
    ]);
  });
});

describe("findWordChanges: additions and removals", () => {
  it("finds a pure addition", () => {
    expect(changesOf("Open the file.", "Open the new file.").changes).toEqual([
      { before: "", after: "new", line: 1 },
    ]);
  });

  it("finds a pure removal with the line where it was", () => {
    expect(
      changesOf("x\nOpen the new file.\ny", "x\nOpen the file.\ny").changes,
    ).toEqual([{ before: "new", after: "", line: 2 }]);
  });

  it.each([
    ["a\nb\nc\n", "a\nb\n", 2],
    ["a\nb\nc", "a\nb", 2],
    ["x\ny\n", "x\n", 1],
    ["x\ny", "x", 1],
    ["a\n", "", 1],
    ["a", "", 1],
  ])(
    "keeps a removal at the end of a doc on the last line (%j to %j)",
    (before, after, line) => {
      const result = changesOf(before, after);
      expect(result.changes).toHaveLength(1);
      expect(result.changes[0]?.line).toBe(line);
    },
  );

  it("finds a whole added paragraph", () => {
    expect(changesOf("a\n\nb\n", "a\n\nnew para\n\nb\n").changes).toEqual([
      { before: "", after: "new para", line: 3 },
    ]);
  });

  it("finds a whole deleted paragraph", () => {
    expect(changesOf("a\n\nold para\n\nb\n", "a\n\nb\n").changes).toEqual([
      { before: "old para", after: "", line: 3 },
    ]);
  });
});

describe("findWordChanges: white space only", () => {
  it.each([
    ["extra spaces", "a  b", "a b"],
    [
      "a re-wrapped paragraph",
      "one two three four\nfive six",
      "one two\nthree four five six",
    ],
    ["CRLF against LF", "a\r\nb", "a\nb"],
    ["a BOM added", "a b", BOM + "a b"],
    ["identical texts", "same", "same"],
    ["both empty", "", ""],
    ["an extra blank line", "a\nb", "a\n\n\nb"],
  ])("finds nothing for %s", (_name, before, after) => {
    expect(changesOf(before, after)).toEqual({
      kind: "compared",
      changes: [],
      dropped: 0,
    });
  });
});

describe("findWordChanges: limits", () => {
  it("keeps a change of 100 characters", () => {
    const long = "x".repeat(MAX_CHANGE_CHARS);
    expect(changesOf(`a ${long} b`, "a b")).toEqual({
      kind: "compared",
      changes: [{ before: long, after: "", line: 1 }],
      dropped: 0,
    });
  });

  it("drops a change of 101 characters on the removed side", () => {
    const long = "x".repeat(MAX_CHANGE_CHARS + 1);
    expect(changesOf(`a ${long} b`, "a b")).toEqual({
      kind: "compared",
      changes: [],
      dropped: 1,
    });
  });

  it("drops a change of 101 characters on the added side", () => {
    const long = "x".repeat(MAX_CHANGE_CHARS + 1);
    expect(changesOf("a b", `a ${long} b`)).toEqual({
      kind: "compared",
      changes: [],
      dropped: 1,
    });
  });

  it("measures the size after white space is collapsed", () => {
    const spaced = "x ".repeat(50).trim();
    expect(spaced.length).toBe(99);
    expect(changesOf(`a\n\n\n    ${spaced} b`, "a b").dropped).toBe(0);
  });

  it("drops a block over the block limit and still finds a small change elsewhere", () => {
    const big = "word ".repeat(MAX_BLOCK_CHARS / 5 + 10);
    const before = `Click Login now\n\nkeep\n\n${big}\n`;
    const after = `Click Log in now\n\nkeep\n\n`;
    const result = changesOf(before, after);
    expect(result.dropped).toBe(1);
    expect(result.changes).toEqual([
      { before: "Login", after: "Log in", line: 1 },
    ]);
  });

  it("compares a block exactly at the block limit", () => {
    const text = "y".repeat(MAX_BLOCK_CHARS);
    const result = changesOf(`${text}\n`, "z\n");
    // Compared (not skipped for size), but the change is too long to keep.
    expect(result).toEqual({ kind: "compared", changes: [], dropped: 1 });
    const small = changesOf("a\n", `${"w".repeat(MAX_BLOCK_CHARS)}\n`);
    expect(small.dropped).toBe(1);
  });

  it("counts a block whose word diff is too long", () => {
    const left = Array.from({ length: 700 }, (_, i) => `a${String(i)}`).join(
      " ",
    );
    const right = Array.from({ length: 700 }, (_, i) => `b${String(i)}`).join(
      " ",
    );
    expect(changesOf(`${left}\n`, `${right}\n`)).toEqual({
      kind: "compared",
      changes: [],
      dropped: 1,
    });
  });

  it("gives too-different for two unrelated texts of 2,000 lines", () => {
    const left = Array.from({ length: 2000 }, (_, i) => `left ${String(i)}`);
    const right = Array.from({ length: 2000 }, (_, i) => `right ${String(i)}`);
    expect(findWordChanges(left.join("\n"), right.join("\n"))).toEqual({
      kind: "too-different",
    });
  });

  it("compares texts just under the line limit", () => {
    const edits = MAX_LINE_EDITS / 2 - 10;
    const left = Array.from({ length: edits }, (_, i) => `left ${String(i)}`);
    const right = Array.from({ length: edits }, (_, i) => `right ${String(i)}`);
    expect(findWordChanges(left.join("\n"), right.join("\n")).kind).toBe(
      "compared",
    );
  });
});

describe("findWordChanges: odd input", () => {
  it("does not throw for empty, NUL and lone surrogate text", () => {
    const lone = String.fromCharCode(0xd800);
    for (const [a, b] of [
      ["", ""],
      ["", "a"],
      ["a", ""],
      ["a\u0000b", "a\u0000c"],
      [`a ${lone} b`, `a ${lone}${lone} b`],
    ] as const) {
      expect(findWordChanges(a, b).kind).toBe("compared");
    }
  });

  it("finds a change that starts on a later line of an added block", () => {
    const result = changesOf("a\nb", "a\n\n\nnew b");
    expect(result.changes).toEqual([{ before: "", after: "new", line: 4 }]);
  });
});
