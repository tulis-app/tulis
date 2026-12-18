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
      changes: [
        {
          before: "Login",
          after: "Log in",
          line: 1,
          inCode: false,
          inMarkup: false,
          nextToPrevious: false,
        },
      ],
      dropped: 0,
    });
  });

  it("finds Select replaced by Click", () => {
    expect(
      changesOf("Select the button.", "Click the button.").changes,
    ).toEqual([
      {
        before: "Select",
        after: "Click",
        line: 1,
        inCode: false,
        inMarkup: false,
        nextToPrevious: false,
      },
    ]);
  });

  it("reports line 3 for a change on the third of five lines", () => {
    const result = changesOf("a\nb\nc\nd\ne\n", "a\nb\nC\nd\ne\n");
    expect(result.changes).toEqual([
      {
        before: "c",
        after: "C",
        line: 3,
        inCode: false,
        inMarkup: false,
        nextToPrevious: false,
      },
    ]);
  });

  it("gives changes in text order with their own lines", () => {
    const result = changesOf("p1 old\n\np2 old", "p1 new\n\np2 new");
    expect(result.changes).toEqual([
      {
        before: "old",
        after: "new",
        line: 1,
        inCode: false,
        inMarkup: false,
        nextToPrevious: false,
      },
      {
        before: "old",
        after: "new",
        line: 3,
        inCode: false,
        inMarkup: false,
        nextToPrevious: false,
      },
    ]);
  });

  it("counts lines in the new text when earlier lines were added", () => {
    const result = changesOf("a\nold\n", "x\ny\nz\nnew\n");
    expect(result.changes.map((change) => change.line)).toEqual([1]);
    const later = changesOf("keep\nold\n", "added\nkeep\nnew\n");
    expect(later.changes).toEqual([
      {
        before: "",
        after: "added",
        line: 1,
        inCode: false,
        inMarkup: false,
        nextToPrevious: false,
      },
      {
        before: "old",
        after: "new",
        line: 3,
        inCode: false,
        inMarkup: false,
        nextToPrevious: false,
      },
    ]);
  });

  it("joins a change across a line break", () => {
    expect(changesOf("log\nin", "login").changes).toEqual([
      {
        before: "log in",
        after: "login",
        line: 1,
        inCode: false,
        inMarkup: false,
        nextToPrevious: false,
      },
    ]);
  });

  it("gives the exact text diffWords gives for e-mail and email", () => {
    expect(changesOf("e-mail me", "email me").changes).toEqual([
      {
        before: "e-mail",
        after: "email",
        line: 1,
        inCode: false,
        inMarkup: false,
        nextToPrevious: false,
      },
    ]);
  });

  it("gives the exact text diffWords gives for set up and setup", () => {
    expect(changesOf("set up now", "setup now").changes).toEqual([
      {
        before: "set up",
        after: "setup",
        line: 1,
        inCode: false,
        inMarkup: false,
        nextToPrevious: false,
      },
    ]);
  });
});

describe("findWordChanges: additions and removals", () => {
  it("finds a pure addition", () => {
    expect(changesOf("Open the file.", "Open the new file.").changes).toEqual([
      {
        before: "",
        after: "new",
        line: 1,
        inCode: false,
        inMarkup: false,
        nextToPrevious: false,
      },
    ]);
  });

  it("finds a pure removal with the line where it was", () => {
    expect(
      changesOf("x\nOpen the new file.\ny", "x\nOpen the file.\ny").changes,
    ).toEqual([
      {
        before: "new",
        after: "",
        line: 2,
        inCode: false,
        inMarkup: false,
        nextToPrevious: false,
      },
    ]);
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
      {
        before: "",
        after: "new para",
        line: 3,
        inCode: false,
        inMarkup: false,
        nextToPrevious: false,
      },
    ]);
  });

  it("finds a whole deleted paragraph", () => {
    expect(changesOf("a\n\nold para\n\nb\n", "a\n\nb\n").changes).toEqual([
      {
        before: "old para",
        after: "",
        line: 3,
        inCode: false,
        inMarkup: false,
        nextToPrevious: false,
      },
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
      changes: [
        {
          before: long,
          after: "",
          line: 1,
          inCode: false,
          inMarkup: false,
          nextToPrevious: false,
        },
      ],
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
      {
        before: "Login",
        after: "Log in",
        line: 1,
        inCode: false,
        inMarkup: false,
        nextToPrevious: false,
      },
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
    expect(result.changes).toEqual([
      {
        before: "",
        after: "new",
        line: 4,
        inCode: false,
        inMarkup: false,
        nextToPrevious: false,
      },
    ]);
  });
});

/** The change fields the code and join checks need. */
function marks(before: string, after: string) {
  return changesOf(before, after).changes.map((change) => ({
    before: change.before,
    after: change.after,
    inCode: change.inCode,
    inMarkup: change.inMarkup,
    nextToPrevious: change.nextToPrevious,
  }));
}

describe("findWordChanges: code marks", () => {
  it("marks a change inside inline code", () => {
    expect(
      marks("Run `npm install foo` first.", "Run `npm install bar` first."),
    ).toEqual([
      {
        before: "foo",
        after: "bar",
        inCode: true,
        inMarkup: false,
        nextToPrevious: false,
      },
    ]);
  });

  it("marks a change inside a fenced block", () => {
    const before = "Intro\n\n```sh\nlogin --user admin\n```\n\nEnd";
    const after = "Intro\n\n```sh\nlog in --user admin\n```\n\nEnd";
    const result = marks(before, after);
    expect(result.map((change) => change.inCode)).toEqual([true]);
  });

  it("does not mark a change just after a closing fence", () => {
    const before = "```\ncode\n```\nTo login now.";
    const after = "```\ncode\n```\nTo log in now.";
    const result = marks(before, after);
    expect(result.length).toBeGreaterThan(0);
    expect(result.every((change) => !change.inCode)).toBe(true);
  });

  it("does not mark a change before an opening fence", () => {
    const result = marks(
      "Click it.\n```\ncode\n```",
      "Press it.\n```\ncode\n```",
    );
    expect(result).toEqual([
      {
        before: "Click",
        after: "Press",
        inCode: false,
        inMarkup: false,
        nextToPrevious: false,
      },
    ]);
  });

  it("marks a pure removal inside inline code", () => {
    const result = marks(
      "Run `npm install foo` now.",
      "Run `npm install` now.",
    );
    expect(result).toEqual([
      {
        before: "foo",
        after: "",
        inCode: true,
        inMarkup: false,
        nextToPrevious: false,
      },
    ]);
  });

  it("does not mark a pure removal just outside inline code", () => {
    const result = marks("Run `npm` very now.", "Run `npm` now.");
    expect(result).toEqual([
      {
        before: "very",
        after: "",
        inCode: false,
        inMarkup: false,
        nextToPrevious: false,
      },
    ]);
  });

  it("finds the right code range with changes on later lines", () => {
    const before = "one\ntwo `x`\nthree\nfour `y` five";
    const after = "one\ntwo `x`\n3\nfour `z` five";
    expect(marks(before, after).map((change) => change.inCode)).toEqual([
      false,
      true,
    ]);
  });
});

describe("findWordChanges: joined pieces", () => {
  it("gives one change for Click the to Select", () => {
    expect(marks("Click the OK button.", "Select OK button.")).toEqual([
      {
        before: "Click the",
        after: "Select",
        inCode: false,
        inMarkup: false,
        nextToPrevious: false,
      },
    ]);
  });

  it("does not mark two changes with a word between them", () => {
    const result = marks("Click the big OK button.", "Select the big OK key.");
    expect(result).toHaveLength(2);
    expect(result.map((change) => change.nextToPrevious)).toEqual([
      false,
      false,
    ]);
  });

  it("does not mark changes in different blocks", () => {
    const before = "Click one.\nkeep\nClick two.";
    const after = "Press one.\nkeep\nPress two.";
    const result = marks(before, after);
    expect(result).toHaveLength(2);
    expect(result.map((change) => change.nextToPrevious)).toEqual([
      false,
      false,
    ]);
  });

  it("marks the second piece of a split login", () => {
    expect(
      marks("is this for of log in in the", "is this for of login in the"),
    ).toEqual([
      {
        before: "log",
        after: "login",
        inCode: false,
        inMarkup: false,
        nextToPrevious: false,
      },
      {
        before: "in",
        after: "",
        inCode: false,
        inMarkup: false,
        nextToPrevious: true,
      },
    ]);
  });

  it("marks the second piece of a split log in", () => {
    expect(
      marks("is this for of login in the", "is this for of log in in the"),
    ).toEqual([
      {
        before: "login",
        after: "log",
        inCode: false,
        inMarkup: false,
        nextToPrevious: false,
      },
      {
        before: "",
        after: "in",
        inCode: false,
        inMarkup: false,
        nextToPrevious: true,
      },
    ]);
  });

  it("marks the second piece when the word repeats more than twice", () => {
    expect(
      marks("is this log in in in the", "is this login in in the"),
    ).toEqual([
      {
        before: "log",
        after: "login",
        inCode: false,
        inMarkup: false,
        nextToPrevious: false,
      },
      {
        before: "in",
        after: "",
        inCode: false,
        inMarkup: false,
        nextToPrevious: true,
      },
    ]);
  });

  it("does not mark a removal when the text between is another repeat", () => {
    expect(marks("a log in on in x", "a login in on x")).toEqual([
      {
        before: "log",
        after: "login",
        inCode: false,
        inMarkup: false,
        nextToPrevious: false,
      },
      {
        before: "in",
        after: "",
        inCode: false,
        inMarkup: false,
        nextToPrevious: false,
      },
    ]);
  });

  it("does not mark a removal when the word between differs", () => {
    expect(marks("of log on in the", "of login on the")).toEqual([
      {
        before: "log",
        after: "login",
        inCode: false,
        inMarkup: false,
        nextToPrevious: false,
      },
      {
        before: "in",
        after: "",
        inCode: false,
        inMarkup: false,
        nextToPrevious: false,
      },
    ]);
  });

  it("does not mark a replacement even when the word between matches", () => {
    expect(marks("click now save", "select now now")).toEqual([
      {
        before: "click",
        after: "select",
        inCode: false,
        inMarkup: false,
        nextToPrevious: false,
      },
      {
        before: "save",
        after: "now",
        inCode: false,
        inMarkup: false,
        nextToPrevious: false,
      },
    ]);
  });
});

/** The markup flags of each change, with the words, for a swap of one word. */
function markupFlags(before: string, after: string) {
  return changesOf(before, after).changes.map((change) => ({
    before: change.before,
    after: change.after,
    inCode: change.inCode,
    inMarkup: change.inMarkup,
  }));
}

describe("findWordChanges: markup marks", () => {
  it("counts a link text change when the target stays", () => {
    expect(
      markupFlags("See [Click here](a.md).", "See [Select here](a.md)."),
    ).toEqual([
      { before: "Click", after: "Select", inCode: false, inMarkup: false },
    ]);
  });

  it("marks a change of a web address inside a link target", () => {
    expect(
      markupFlags(
        "See [docs](https://x.example/blob/a).",
        "See [docs](https://x.example/tree/a).",
      ),
    ).toEqual([
      {
        before: "blob",
        after: "tree",
        inCode: false,
        inMarkup: true,
      },
    ]);
  });

  it("marks a change in an image target but not in its alt text", () => {
    expect(
      markupFlags("![Click icon](img/a.png)", "![Select icon](img/b.png)"),
    ).toEqual([
      { before: "Click", after: "Select", inCode: false, inMarkup: false },
      {
        before: "a",
        after: "b",
        inCode: false,
        inMarkup: true,
      },
    ]);
  });

  it("marks a change in a reference definition", () => {
    expect(
      markupFlags("[guide]: concepts/intro\n", "[guide]: tasks/intro\n"),
    ).toEqual([
      {
        before: "concepts",
        after: "tasks",
        inCode: false,
        inMarkup: true,
      },
    ]);
  });

  it("marks a bare web address", () => {
    expect(
      markupFlags("Go to https://a.example now", "Go to https://b.example now"),
    ).toEqual([
      {
        before: "a",
        after: "b",
        inCode: false,
        inMarkup: true,
      },
    ]);
  });

  it("marks a shortcode change", () => {
    expect(
      markupFlags("{{< note >}}\nBody.\n", "{{< warning >}}\nBody.\n"),
    ).toEqual([
      { before: "note", after: "warning", inCode: false, inMarkup: true },
    ]);
  });

  it("marks a change of an HTML attribute but not of the text between tags", () => {
    expect(
      markupFlags('<a href="old.md">Click</a>', '<a href="new.md">Select</a>'),
    ).toEqual([
      { before: "old", after: "new", inCode: false, inMarkup: true },
      { before: "Click", after: "Select", inCode: false, inMarkup: false },
    ]);
  });

  it("does not mark prose between two tags", () => {
    expect(markupFlags("<b>Click</b> it", "<b>Select</b> it")).toEqual([
      { before: "Click", after: "Select", inCode: false, inMarkup: false },
    ]);
  });

  it("marks a change after an unclosed opener to the end of the line only", () => {
    expect(
      markupFlags("{{ click here\nClick on", "{{ select here\nSelect on"),
    ).toEqual([
      { before: "click", after: "select", inCode: false, inMarkup: true },
      { before: "Click", after: "Select", inCode: false, inMarkup: false },
    ]);
  });

  it("counts markup inside code as code, not as markup", () => {
    expect(
      markupFlags(
        "Run `curl https://a.example` now",
        "Run `curl https://b.example` now",
      ),
    ).toEqual([
      {
        before: "a",
        after: "b",
        inCode: true,
        inMarkup: false,
      },
    ]);
  });

  it("marks the same changes in CRLF text as in LF text", () => {
    const lf = markupFlags(
      "[a](x/one.md)\nClick it\n",
      "[a](x/two.md)\nSelect it\n",
    );
    const crlf = markupFlags(
      "[a](x/one.md)\r\nClick it\r\n",
      "[a](x/two.md)\r\nSelect it\r\n",
    );
    expect(crlf).toEqual(lf);
    expect(lf.map((change) => change.inMarkup)).toEqual([true, false]);
  });

  it("does not mark a prose line that looks like a footnote definition", () => {
    expect(markupFlags("[^1]: Click it", "[^1]: Select it")).toEqual([
      { before: "Click", after: "Select", inCode: false, inMarkup: false },
    ]);
  });
});
