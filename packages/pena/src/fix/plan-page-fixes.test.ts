import { describe, expect, it } from "vitest";
import { TEMPLATE_REWRITE_CHECK } from "../checker/check-model.js";
import {
  outcomeOf,
  rewriteOf,
  wordFlag,
} from "../test-support/fix-fixtures.js";
import { planPageFixes } from "./plan-page-fixes.js";

const BOM = String.fromCodePoint(0xfeff);

function slice(text: string, word: string): [number, number] {
  const start = text.indexOf(word);
  return [start, start + word.length];
}

describe("planPageFixes", () => {
  it("makes one edit for one word flag", () => {
    const text = "Please log in now.\n";
    const [s, e] = slice(text, "log in");
    const plan = planPageFixes(
      { outcome: outcomeOf([wordFlag(s, e, "sign in")]), rewrites: [] },
      text,
    );
    expect(plan).toEqual({
      edits: [
        {
          range: { start: s, end: e },
          text: "sign in",
          checkId: "term.sign-in",
        },
      ],
      left: 0,
    });
  });

  it("sorts two word flags by position", () => {
    const text = "log in, then log in again.";
    const plan = planPageFixes(
      {
        outcome: outcomeOf([wordFlag(14, 20, "B"), wordFlag(0, 6, "A")]),
        rewrites: [],
      },
      text,
    );
    expect(plan.edits.map((x) => x.text)).toEqual(["A", "B"]);
    expect(plan.left).toBe(0);
  });

  it("uses the suggestion as given, with a capital and an ending", () => {
    const text = "Logging in is easy.";
    const plan = planPageFixes(
      { outcome: outcomeOf([wordFlag(0, 10, "Signing in")]), rewrites: [] },
      text,
    );
    expect(plan.edits[0]?.text).toBe("Signing in");
  });

  it("turns a rewrite into an edit", () => {
    const text = "Click   the button.\n";
    const plan = planPageFixes(
      {
        outcome: outcomeOf([]),
        rewrites: [rewriteOf(0, 19, "Click the button.", "Select the button.")],
      },
      text,
    );
    expect(plan).toEqual({
      edits: [
        {
          range: { start: 0, end: 19 },
          text: "Select the button.",
          checkId: TEMPLATE_REWRITE_CHECK,
        },
      ],
      left: 0,
    });
  });

  it("counts a word flag inside a rewrite as fixed with no extra edit", () => {
    const text = "Please log in now.\n";
    const plan = planPageFixes(
      {
        outcome: outcomeOf([wordFlag(7, 13, "sign in")]),
        rewrites: [
          rewriteOf(0, 18, "Please log in now.", "Please sign in now."),
        ],
      },
      text,
    );
    expect(plan.edits).toHaveLength(1);
    expect(plan.edits[0]?.checkId).toBe(TEMPLATE_REWRITE_CHECK);
    expect(plan.left).toBe(0);
  });

  it("leaves a word flag that partly overlaps a rewrite", () => {
    const text = "Please log in now.\n";
    const plan = planPageFixes(
      {
        outcome: outcomeOf([wordFlag(10, 24, "zzz")]),
        rewrites: [
          rewriteOf(0, 18, "Please log in now.", "Please sign in now."),
        ],
      },
      text + "padding padding",
    );
    expect(plan.edits).toHaveLength(1);
    expect(plan.left).toBe(1);
  });

  it("leaves a rewrite that spans two lines but still fixes its words", () => {
    const text = "Please log\nin now.\n";
    const plan = planPageFixes(
      {
        outcome: outcomeOf([wordFlag(7, 10, "sign")]),
        rewrites: [
          rewriteOf(0, 18, "Please log in now.", "Please sign in now."),
        ],
      },
      text,
    );
    expect(plan.edits.map((x) => x.checkId)).toEqual(["term.sign-in"]);
    expect(plan.left).toBe(1);
  });

  it("leaves a rewrite with a carriage return inside", () => {
    const text = "Please log\r\nin now.\r\n";
    const plan = planPageFixes(
      {
        outcome: outcomeOf([]),
        rewrites: [rewriteOf(0, 19, "Please log in now.", "Other.")],
      },
      text,
    );
    expect(plan).toEqual({ edits: [], left: 1 });
  });

  it("leaves a rewrite whose text does not match the source", () => {
    const text = "Click the button.\n";
    const plan = planPageFixes(
      {
        outcome: outcomeOf([]),
        rewrites: [rewriteOf(0, 17, "Press the button.", "Select the button.")],
      },
      text,
    );
    expect(plan).toEqual({ edits: [], left: 1 });
  });

  it("leaves a rewrite that overlaps an earlier accepted rewrite", () => {
    const text = "One two three four.\n";
    const plan = planPageFixes(
      {
        outcome: outcomeOf([]),
        rewrites: [
          rewriteOf(8, 19, "three four.", "B"),
          rewriteOf(0, 13, "One two three", "A"),
        ],
      },
      text,
    );
    expect(plan.edits.map((x) => x.text)).toEqual(["A"]);
    expect(plan.left).toBe(1);
  });

  it("leaves and counts flags without a suggestion", () => {
    const text = "Some text here.\n";
    const plan = planPageFixes(
      {
        outcome: outcomeOf([wordFlag(0, 4, undefined, "heading.case")]),
        rewrites: [],
      },
      text,
    );
    expect(plan).toEqual({ edits: [], left: 1 });
  });

  it("leaves a suggestion equal to the source text", () => {
    const text = "sign in\n";
    const plan = planPageFixes(
      { outcome: outcomeOf([wordFlag(0, 7, "sign in")]), rewrites: [] },
      text,
    );
    expect(plan).toEqual({ edits: [], left: 1 });
  });

  it("reads offsets after a byte order mark", () => {
    const text = `${BOM}Please log in now.\n`;
    const same = planPageFixes(
      { outcome: outcomeOf([wordFlag(7, 13, "log in")]), rewrites: [] },
      text,
    );
    expect(same).toEqual({ edits: [], left: 1 });
    const other = planPageFixes(
      { outcome: outcomeOf([wordFlag(7, 13, "sign in")]), rewrites: [] },
      text,
    );
    expect(other.edits).toHaveLength(1);
  });

  it("keeps a rewrite on a BOM page", () => {
    const text = `${BOM}Click the button.\n`;
    const plan = planPageFixes(
      {
        outcome: outcomeOf([]),
        rewrites: [rewriteOf(0, 17, "Click the button.", "Select it.")],
      },
      text,
    );
    expect(plan.edits).toHaveLength(1);
  });

  it("fixes word flags on CRLF pages", () => {
    const text = "Line one.\r\nPlease log in now.\r\n";
    const start = text.indexOf("log in") - 1; // CR counts in the source
    const plan = planPageFixes(
      {
        outcome: outcomeOf([wordFlag(start + 1, start + 7, "sign in")]),
        rewrites: [],
      },
      text,
    );
    expect(plan.edits).toHaveLength(1);
    expect(plan.left).toBe(0);
  });

  it("leaves a word flag that overlaps an earlier one", () => {
    const text = "log in again\n";
    const plan = planPageFixes(
      {
        outcome: outcomeOf([wordFlag(4, 12, "B"), wordFlag(0, 6, "A")]),
        rewrites: [],
      },
      text,
    );
    expect(plan.edits.map((x) => x.text)).toEqual(["A"]);
    expect(plan.left).toBe(1);
  });

  it("never edits an empty, reversed or out-of-range range", () => {
    const text = "short\n";
    const plan = planPageFixes(
      {
        outcome: outcomeOf([
          wordFlag(2, 2, "a"),
          wordFlag(4, 1, "b"),
          wordFlag(3, 99, "c"),
          wordFlag(-1, 2, "d"),
        ]),
        rewrites: [rewriteOf(3, 99, "x", "y"), rewriteOf(2, 2, "", "z")],
      },
      text,
    );
    expect(plan).toEqual({ edits: [], left: 6 });
  });

  it("leaves a rewrite whose sentence has a lone carriage return", () => {
    const text = "Please log\rin now.\n";
    const plan = planPageFixes(
      {
        outcome: outcomeOf([]),
        rewrites: [rewriteOf(0, 18, "Please log in now.", "Other.")],
      },
      text,
    );
    expect(plan).toEqual({ edits: [], left: 1 });
  });

  it("fixes a rewrite that starts where the one before it ends", () => {
    const text = "One. Two.\n";
    const plan = planPageFixes(
      {
        outcome: outcomeOf([]),
        rewrites: [rewriteOf(0, 5, "One.", "A"), rewriteOf(5, 9, "Two.", "B")],
      },
      text,
    );
    expect(plan.edits.map((x) => x.text)).toEqual(["A", "B"]);
    expect(plan.left).toBe(0);
  });

  it("counts a word flag as inside a rewrite at either edge", () => {
    const text = "Please log in now.\n";
    const rewrite = rewriteOf(0, 18, "Please log in now.", "R");
    const atStart = planPageFixes(
      { outcome: outcomeOf([wordFlag(0, 6, "x")]), rewrites: [rewrite] },
      text,
    );
    const atEnd = planPageFixes(
      { outcome: outcomeOf([wordFlag(14, 18, "x")]), rewrites: [rewrite] },
      text,
    );
    expect(atStart.edits).toHaveLength(1);
    expect(atStart.left).toBe(0);
    expect(atEnd.edits).toHaveLength(1);
    expect(atEnd.left).toBe(0);
  });

  it("leaves a word flag that starts before a rewrite and ends inside it", () => {
    const text = "Say: Please log in now.\n";
    const plan = planPageFixes(
      {
        outcome: outcomeOf([wordFlag(0, 10, "x")]),
        rewrites: [rewriteOf(5, 23, "Please log in now.", "R")],
      },
      text,
    );
    expect(plan.edits).toHaveLength(1);
    expect(plan.left).toBe(1);
  });

  it("fixes word flags that touch a rewrite on either side", () => {
    const text = "AB. Please log in now. CD\n";
    const plan = planPageFixes(
      {
        outcome: outcomeOf([wordFlag(0, 4, "x"), wordFlag(22, 25, "y")]),
        rewrites: [rewriteOf(4, 22, "Please log in now.", "R")],
      },
      text,
    );
    expect(plan.edits.map((x) => x.text)).toEqual(["x", "R", "y"]);
    expect(plan.left).toBe(0);
  });

  it("fixes two word flags that touch", () => {
    const text = "abcdef\n";
    const plan = planPageFixes(
      {
        outcome: outcomeOf([wordFlag(0, 3, "X"), wordFlag(3, 6, "Y")]),
        rewrites: [],
      },
      text,
    );
    expect(plan.edits.map((x) => x.text)).toEqual(["X", "Y"]);
    expect(plan.left).toBe(0);
  });

  it("puts a word edit before a later rewrite edit in page order", () => {
    const text = "log in. Click the button.\n";
    const plan = planPageFixes(
      {
        outcome: outcomeOf([wordFlag(0, 6, "sign in")]),
        rewrites: [rewriteOf(8, 25, "Click the button.", "R")],
      },
      text,
    );
    expect(plan.edits.map((x) => x.text)).toEqual(["sign in", "R"]);
  });
});
