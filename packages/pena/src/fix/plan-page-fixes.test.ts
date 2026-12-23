import { afterEach, describe, expect, it, vi } from "vitest";
import { TEMPLATE_REWRITE_CHECK } from "../checker/check-model.js";
import {
  flagOf,
  outcomeOf,
  rewriteOf,
  wordFlag,
} from "../test-support/fix-fixtures.js";
import { applyFixEdits } from "./apply-fix-edits.js";
import { planPageFixes } from "./plan-page-fixes.js";

const BOM = String.fromCodePoint(0xfeff);
const SUBJECT = expect.any(Object) as unknown;

/** A plan item that is left for a person, whatever its subject. */
function leftItem(reason: string): object {
  return { subject: SUBJECT, status: "left", reason, edits: [] };
}

/** A plan item that the given edits fix. */
function fixedItem(edits: readonly object[]): object {
  return { subject: SUBJECT, status: "fixed", reason: undefined, edits };
}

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
      fixed: 1,
      fixedByCheck: new Map([["term.sign-in", 1]]),
      left: 0,
      items: [
        fixedItem([
          {
            range: { start: s, end: e },
            text: "sign in",
            checkId: "term.sign-in",
          },
        ]),
      ],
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
    expect(plan.fixed).toBe(2);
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
      fixed: 1,
      fixedByCheck: new Map([[TEMPLATE_REWRITE_CHECK, 1]]),
      left: 0,
      items: [
        fixedItem([
          {
            range: { start: 0, end: 19 },
            text: "Select the button.",
            checkId: TEMPLATE_REWRITE_CHECK,
          },
        ]),
      ],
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
    expect(plan.fixed).toBe(1);
    expect(plan.fixedByCheck).toEqual(new Map([[TEMPLATE_REWRITE_CHECK, 1]]));
    expect(plan.left).toBe(0);
  });

  it("counts fixes by check name, adding up flags of one check", () => {
    const text = "log in, log in, then log on.\n";
    const plan = planPageFixes(
      {
        outcome: outcomeOf([
          wordFlag(0, 6, "sign in"),
          wordFlag(8, 14, "sign in"),
          wordFlag(21, 27, "sign on", "term.sign-on"),
        ]),
        rewrites: [],
      },
      text,
    );
    expect(plan.fixedByCheck).toEqual(
      new Map([
        ["term.sign-in", 2],
        ["term.sign-on", 1],
      ]),
    );
    expect(plan.fixed).toBe(3);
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
    expect(plan.fixed).toBe(1);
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
    expect(plan).toEqual({
      edits: [],
      fixed: 0,
      fixedByCheck: new Map(),
      left: 1,
      items: [leftItem("cannot-place")],
    });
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
    expect(plan).toEqual({
      edits: [],
      fixed: 0,
      fixedByCheck: new Map(),
      left: 1,
      items: [leftItem("cannot-place")],
    });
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
    expect(plan).toEqual({
      edits: [],
      fixed: 0,
      fixedByCheck: new Map(),
      left: 1,
      items: [leftItem("no-automatic-fix")],
    });
  });

  it("leaves a suggestion equal to the source text", () => {
    const text = "sign in\n";
    const plan = planPageFixes(
      { outcome: outcomeOf([wordFlag(0, 7, "sign in")]), rewrites: [] },
      text,
    );
    expect(plan).toEqual({
      edits: [],
      fixed: 0,
      fixedByCheck: new Map(),
      left: 1,
      items: [leftItem("already-written")],
    });
  });

  it("reads offsets after a byte order mark", () => {
    const text = `${BOM}Please log in now.\n`;
    const same = planPageFixes(
      { outcome: outcomeOf([wordFlag(7, 13, "log in")]), rewrites: [] },
      text,
    );
    expect(same).toEqual({
      edits: [],
      fixed: 0,
      fixedByCheck: new Map(),
      left: 1,
      items: [leftItem("already-written")],
    });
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
    expect(plan).toEqual({
      edits: [],
      fixed: 0,
      fixedByCheck: new Map(),
      left: 6,
      items: Array.from({ length: 6 }, () => leftItem("cannot-place")),
    });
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
    expect(plan).toEqual({
      edits: [],
      fixed: 0,
      fixedByCheck: new Map(),
      left: 1,
      items: [leftItem("cannot-place")],
    });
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

  describe("fixes that change a few characters", () => {
    const FENCE = "code.fence";
    const PROMPT = "code.shell-prompt";
    const LANG = "code.lang-name.shell";

    /** The range of `needle` in `text`, proven by slicing it back. */
    function rangeOf(text: string, needle: string): [number, number] {
      const start = text.indexOf(needle);
      expect(start).toBeGreaterThanOrEqual(0);
      expect(text.slice(start, start + needle.length)).toBe(needle);
      return [start, start + needle.length];
    }

    const BLOCK = "```sh\n$ ls\n```\n";

    it("fixes a language name and a prompt on one block, though the ranges overlap", () => {
      const [s, e] = rangeOf(BLOCK, "```sh\n$ ls\n```");
      const plan = planPageFixes(
        {
          outcome: outcomeOf([
            flagOf(PROMPT, "dollar", "none", s, e),
            flagOf(LANG, "sh", "shell", s, e),
          ]),
          rewrites: [],
        },
        BLOCK,
      );
      expect(plan.edits.map((x) => x.checkId)).toEqual([LANG, PROMPT]);
      expect(applyFixEdits(BLOCK, plan.edits)).toBe("```shell\nls\n```\n");
      expect(plan.fixed).toBe(2);
      expect(plan.left).toBe(0);
    });

    it("counts one fixed flag for a fix with many edits", () => {
      const text = "```sh\n$ a\n$ b\n$ c\n```\n";
      const [s, e] = rangeOf(text, "```sh\n$ a\n$ b\n$ c\n```");
      const plan = planPageFixes(
        {
          outcome: outcomeOf([flagOf(PROMPT, "dollar", "none", s, e)]),
          rewrites: [],
        },
        text,
      );
      expect(plan.edits).toHaveLength(3);
      expect(plan.fixed).toBe(1);
      expect(plan.fixedByCheck).toEqual(new Map([[PROMPT, 1]]));
      expect(plan.left).toBe(0);
    });

    it("keeps edits sorted when flags come in another order", () => {
      const text = `${BLOCK}\nlog in\n\n~~~sh\nls\n~~~\n`;
      const [bs, be] = rangeOf(text, "~~~sh\nls\n~~~");
      const [ws, we] = rangeOf(text, "log in");
      const plan = planPageFixes(
        {
          outcome: outcomeOf([
            flagOf(FENCE, "tildes", "backticks", bs, be),
            wordFlag(ws, we, "sign in"),
          ]),
          rewrites: [],
        },
        text,
      );
      const starts = plan.edits.map((x) => x.range.start);
      expect(starts).toEqual([...starts].sort((a, b) => a - b));
      expect(plan.edits).toHaveLength(3);
      expect(plan.fixed).toBe(2);
      // The flag that took two edits counts once.
      expect([...plan.fixedByCheck.values()].reduce((a, b) => a + b)).toBe(2);
    });

    it("leaves a flag that no fix handles and counts it", () => {
      const [s, e] = rangeOf(BLOCK, "ls");
      const plan = planPageFixes(
        {
          outcome: outcomeOf([flagOf("heading.case.h2plus", "a", "b", s, e)]),
          rewrites: [],
        },
        BLOCK,
      );
      expect(plan).toEqual({
        edits: [],
        fixed: 0,
        fixedByCheck: new Map(),
        left: 1,
        items: [leftItem("no-automatic-fix")],
      });
    });

    it("leaves a flag whose range is outside the page", () => {
      const plan = planPageFixes(
        {
          outcome: outcomeOf([flagOf(FENCE, "backticks", "tildes", 0, 999)]),
          rewrites: [],
        },
        BLOCK,
      );
      expect(plan).toEqual({
        edits: [],
        fixed: 0,
        fixedByCheck: new Map(),
        left: 1,
        items: [leftItem("cannot-place")],
      });
    });

    it("leaves a small fix that overlaps a rewrite", () => {
      const text = "```sh\n$ ls\n```\n";
      const [s, e] = rangeOf(text, "```sh\n$ ls\n```");
      const [rs, re] = rangeOf(text, "$ ls");
      const plan = planPageFixes(
        {
          outcome: outcomeOf([flagOf(PROMPT, "dollar", "none", s, e)]),
          rewrites: [rewriteOf(rs, re, "$ ls", "$ ls -a")],
        },
        text,
      );
      expect(plan.edits.map((x) => x.checkId)).toEqual([
        TEMPLATE_REWRITE_CHECK,
      ]);
      expect(plan.fixed).toBe(1);
      expect(plan.left).toBe(1);
    });

    it("leaves a whole flag when one of its edits overlaps a word edit", () => {
      const text = "```sh\n$ ls\n$ pwd\n```\n";
      const [s, e] = rangeOf(text, "```sh\n$ ls\n$ pwd\n```");
      const [ws, we] = rangeOf(text, "$ pwd");
      const plan = planPageFixes(
        {
          outcome: outcomeOf([
            flagOf(PROMPT, "dollar", "none", s, e),
            wordFlag(ws, we, "pwd"),
          ]),
          rewrites: [],
        },
        text,
      );
      expect(plan.edits).toHaveLength(1);
      expect(plan.edits[0]?.checkId).toBe("term.sign-in");
      expect(plan.fixed).toBe(1);
      expect(plan.left).toBe(1);
    });

    it("fixes two flags whose edits only touch", () => {
      // The language name edit ends where the other edit starts.
      const text = "```sh\nls\n```\n";
      const [s, e] = rangeOf(text, "```sh\nls\n```");
      const [ws, we] = rangeOf(text, "sh");
      const plan = planPageFixes(
        {
          outcome: outcomeOf([
            flagOf(LANG, "sh", "shell", s, e),
            wordFlag(we, we + 1, "X"),
          ]),
          rewrites: [],
        },
        text,
      );
      expect(ws).toBe(3);
      expect(plan.edits).toHaveLength(2);
      expect(plan.left).toBe(0);
    });

    describe("insertions", () => {
      // The prompt flag adds `$ ` before "ls" and before "pwd".
      const text = "```sh\nls\npwd\n```\n";
      const [s, e] = rangeOf(text, "```sh\nls\npwd\n```");
      const [ls, le] = rangeOf(text, "ls");
      const addPrompt = flagOf(PROMPT, "none", "dollar", s, e);

      it("accepts an insertion at the end of an accepted edit", () => {
        const plan = planPageFixes(
          {
            outcome: outcomeOf([addPrompt, wordFlag(ls - 2, ls, "x")]),
            rewrites: [],
          },
          text,
        );
        expect(plan.edits.map((x) => x.range.start)).toEqual([
          ls - 2,
          ls,
          le + 1,
        ]);
        expect(plan.fixed).toBe(2);
        expect(plan.left).toBe(0);
      });

      it("leaves an insertion at the start of an accepted edit", () => {
        const plan = planPageFixes(
          {
            outcome: outcomeOf([addPrompt, wordFlag(ls, le, "x")]),
            rewrites: [],
          },
          text,
        );
        expect(plan.edits.map((x) => x.text)).toEqual(["x"]);
        expect(plan.fixed).toBe(1);
        expect(plan.left).toBe(1);
      });

      it("leaves an insertion inside an accepted edit", () => {
        const plan = planPageFixes(
          {
            outcome: outcomeOf([addPrompt, wordFlag(ls - 1, le, "x")]),
            rewrites: [],
          },
          text,
        );
        expect(plan.fixed).toBe(1);
        expect(plan.left).toBe(1);
      });

      it("leaves a flag whose insertion is at the same point as another", () => {
        const second = flagOf(PROMPT, "none", "dollar", s, e);
        const plan = planPageFixes(
          { outcome: outcomeOf([addPrompt, second]), rewrites: [] },
          text,
        );
        expect(plan.edits).toHaveLength(2);
        expect(plan.fixed).toBe(1);
        expect(plan.left).toBe(1);
      });
    });
  });

  describe("items", () => {
    const text = "Please log in now.\nlog in, log in, sign in.\n";

    it("gives one for each flag and rewrite, in page order, agreeing with the counts", () => {
      const inside = wordFlag(7, 13, "sign in");
      const rewrite = rewriteOf(0, 18, "Please log in now.", "R");
      const late = rewriteOf(10, 18, "in now.", "Q");
      const word = wordFlag(19, 25, "sign in");
      const clashing = wordFlag(22, 30, "zzz", "term.other");
      const written = wordFlag(35, 42, "sign in", "term.same");
      const noFix = wordFlag(27, 33, undefined, "heading.case");
      const outside = wordFlag(40, 999, "x", "term.outside");
      const plan = planPageFixes(
        {
          outcome: outcomeOf([outside, written, noFix, clashing, word, inside]),
          rewrites: [late, rewrite],
        },
        text,
      );
      const expected = [
        [rewrite, "fixed", undefined],
        [inside, "inside-rewrite", undefined],
        [late, "left", "overlaps-another-fix"],
        [word, "fixed", undefined],
        [clashing, "left", "overlaps-another-fix"],
        [noFix, "left", "no-automatic-fix"],
        [written, "left", "already-written"],
        [outside, "left", "cannot-place"],
      ] as const;
      expect(plan.items).toHaveLength(expected.length);
      expected.forEach(([subject, status, reason], index) => {
        expect(plan.items[index]?.subject).toBe(subject);
        expect(plan.items[index]?.status).toBe(status);
        expect(plan.items[index]?.reason).toBe(reason);
      });
      const count = (status: string): number =>
        plan.items.filter((item) => item.status === status).length;
      expect(plan.fixed).toBe(count("fixed"));
      expect(plan.left).toBe(count("left"));
      expect(count("inside-rewrite")).toBe(1);
      expect(plan.items.flatMap((item) => item.edits)).toEqual(plan.edits);
    });

    it("lists a flag before a rewrite that starts at the same place", () => {
      const flag = wordFlag(0, 18, undefined, "heading.case");
      const rewrite = rewriteOf(0, 18, "Please log in now.", "R");
      const plan = planPageFixes(
        { outcome: outcomeOf([flag]), rewrites: [rewrite] },
        text,
      );
      expect(plan.items.map((item) => item.subject)).toEqual([flag, rewrite]);
    });
  });

  describe("with stand-in fixes", () => {
    afterEach(() => {
      vi.doUnmock("./flag-fixes.js");
      vi.resetModules();
    });

    /** The planner, with flagFixEdits answering from a list by check ID. */
    async function plannerWith(
      answers: Record<string, readonly [number, number][]>,
    ): Promise<typeof planPageFixes> {
      vi.resetModules();
      vi.doMock("./flag-fixes.js", () => ({
        flagFixEdits: (flag: { observation: { dimension: string } }) =>
          (answers[flag.observation.dimension] ?? []).map(([start, end]) => ({
            range: { start, end },
            text: "Z",
            checkId: flag.observation.dimension,
          })),
      }));
      return (await import("./plan-page-fixes.js")).planPageFixes;
    }

    const text = "0123456789abcdef\n";

    it("leaves a replacement that starts at an accepted insertion", async () => {
      const plan = await plannerWith({
        "a.first": [[5, 5]],
        "b.second": [[5, 8]],
      });
      const result = plan(
        {
          outcome: outcomeOf([
            flagOf("a.first", "x", "y", 1, 2),
            flagOf("b.second", "x", "y", 3, 4),
          ]),
          rewrites: [],
        },
        text,
      );
      expect(result.edits.map((x) => x.checkId)).toEqual(["a.first"]);
      expect(result.left).toBe(1);
      expect(result.items).toEqual([
        fixedItem(result.edits),
        leftItem("overlaps-another-fix"),
      ]);
    });

    it("accepts a replacement that starts where an accepted insertion is not", async () => {
      const plan = await plannerWith({
        "a.first": [[5, 5]],
        "b.second": [[6, 8]],
      });
      const result = plan(
        {
          outcome: outcomeOf([
            flagOf("a.first", "x", "y", 1, 2),
            flagOf("b.second", "x", "y", 3, 4),
          ]),
          rewrites: [],
        },
        text,
      );
      expect(result.edits.map((x) => x.range.start)).toEqual([5, 6]);
      expect(result.left).toBe(0);
    });

    it("leaves a replacement that covers an accepted insertion", async () => {
      const plan = await plannerWith({
        "a.first": [[5, 5]],
        "b.second": [[3, 8]],
      });
      const result = plan(
        {
          outcome: outcomeOf([
            flagOf("a.first", "x", "y", 1, 2),
            flagOf("b.second", "x", "y", 3, 4),
          ]),
          rewrites: [],
        },
        text,
      );
      expect(result.edits.map((x) => x.checkId)).toEqual(["a.first"]);
      expect(result.left).toBe(1);
    });

    it("tries flags in page order, then end, then check ID", async () => {
      const plan = await plannerWith({
        "c.third": [[2, 4]],
        "a.first": [[3, 6]],
        "b.second": [[3, 9]],
      });
      const result = plan(
        {
          outcome: outcomeOf([
            flagOf("c.third", "x", "y", 1, 4),
            flagOf("b.second", "x", "y", 0, 5),
            flagOf("a.first", "x", "y", 0, 5),
          ]),
          rewrites: [],
        },
        text,
      );
      expect(result.edits.map((x) => x.checkId)).toEqual(["a.first"]);
      expect(result.left).toBe(2);
    });

    it("tries a flag that ends sooner before one that ends later", async () => {
      const plan = await plannerWith({
        "b.short": [[3, 6]],
        "a.long": [[3, 9]],
      });
      const result = plan(
        {
          outcome: outcomeOf([
            flagOf("a.long", "x", "y", 0, 9),
            flagOf("b.short", "x", "y", 0, 5),
          ]),
          rewrites: [],
        },
        text,
      );
      expect(result.edits.map((x) => x.checkId)).toEqual(["b.short"]);
    });

    it("leaves a replacement that ends at an accepted insertion's point only when it covers it", async () => {
      const plan = await plannerWith({
        "a.first": [[5, 5]],
        "b.second": [[3, 5]],
        "c.third": [[4, 6]],
      });
      const result = plan(
        {
          outcome: outcomeOf([
            flagOf("a.first", "x", "y", 1, 2),
            flagOf("b.second", "x", "y", 3, 4),
            flagOf("c.third", "x", "y", 4, 5),
          ]),
          rewrites: [],
        },
        text,
      );
      expect(result.edits.map((x) => x.checkId)).toEqual([
        "b.second",
        "a.first",
      ]);
      expect(result.left).toBe(1);
    });

    it("leaves a long replacement that spans several accepted edits", async () => {
      const plan = await plannerWith({
        "a.one": [[2, 3]],
        "b.two": [[5, 5]],
        "c.three": [[7, 9]],
        "d.long": [[1, 12]],
        "e.after": [[12, 13]],
      });
      const result = plan(
        {
          outcome: outcomeOf([
            flagOf("a.one", "x", "y", 0, 1),
            flagOf("b.two", "x", "y", 1, 2),
            flagOf("c.three", "x", "y", 2, 3),
            flagOf("d.long", "x", "y", 3, 4),
            flagOf("e.after", "x", "y", 4, 5),
          ]),
          rewrites: [],
        },
        text,
      );
      expect(result.edits.map((x) => x.checkId)).toEqual([
        "a.one",
        "b.two",
        "c.three",
        "e.after",
      ]);
      expect(result.left).toBe(1);
    });

    it("leaves a flag whose range is outside the page", async () => {
      const plan = await plannerWith({ "a.first": [[2, 3]] });
      const result = plan(
        {
          outcome: outcomeOf([flagOf("a.first", "x", "y", 1, text.length + 1)]),
          rewrites: [],
        },
        text,
      );
      expect(result).toEqual({
        edits: [],
        fixed: 0,
        fixedByCheck: new Map(),
        left: 1,
        items: [leftItem("cannot-place")],
      });
    });

    it("accepts exactly the flags that a plain overlap check accepts", async () => {
      // Each point is drawn on a doubled scale: a replacement covers
      // [2 * start, 2 * end) and an insertion covers [2 * p, 2 * p + 1), so
      // two edits clash exactly when these intervals meet.
      const area = (start: number, end: number): [number, number] =>
        start === end ? [2 * start, 2 * start + 1] : [2 * start, 2 * end];
      let seed = 12345;
      const next = (limit: number): number => {
        seed = (seed * 1103515245 + 12345) % 2147483648;
        return seed % limit;
      };
      for (let round = 0; round < 150; round += 1) {
        const answers: Record<string, [number, number][]> = {};
        const flags = Array.from({ length: 8 }, (_, i) => {
          const edits: [number, number][] = [];
          let at = next(14);
          for (let k = 0; k < 1 + next(2); k += 1) {
            const length = next(3) === 0 ? 0 : 1 + next(6);
            edits.push([at, at + length]);
            at += length + 1 + next(3);
          }
          const dimension = `f${String(i)}.check`;
          answers[dimension] = edits;
          return flagOf(dimension, "x", "y", i, i + 1);
        });
        const accepted: [number, number][] = [];
        const expected: string[] = [];
        for (const flag of flags) {
          const edits = answers[flag.observation.dimension] ?? [];
          const clash = edits.some(([s, e]) =>
            accepted.some(([as, ae]) => {
              const [a1, a2] = area(s, e);
              const [b1, b2] = area(as, ae);
              return a1 < b2 && b1 < a2;
            }),
          );
          if (clash) continue;
          accepted.push(...edits);
          expected.push(flag.observation.dimension);
        }
        const plan = await plannerWith(answers);
        const result = plan(
          { outcome: outcomeOf(flags), rewrites: [] },
          text.repeat(3),
        );
        const got = new Set(result.edits.map((x) => x.checkId));
        expect([...got].sort()).toEqual([...expected].sort());
        expect(result.fixed).toBe(expected.length);
        expect(result.left).toBe(flags.length - expected.length);
        const starts = result.edits.map((x) => x.range.start);
        expect(starts).toEqual([...starts].sort((a, b) => a - b));
      }
    });

    it("leaves a flag whose fix has no edits", async () => {
      const plan = await plannerWith({});
      const result = plan(
        {
          outcome: outcomeOf([flagOf("a.first", "x", "y", 1, 2)]),
          rewrites: [],
        },
        text,
      );
      expect(result).toEqual({
        edits: [],
        fixed: 0,
        fixedByCheck: new Map(),
        left: 1,
        items: [leftItem("no-automatic-fix")],
      });
    });
  });
});
