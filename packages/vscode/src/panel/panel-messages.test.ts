import { describe, expect, it } from "vitest";

import {
  MAX_COUNT_ROWS,
  MAX_EXAMPLE_LINES,
  MAX_PAIR_EXAMPLES,
  MAX_PANEL_FLAGS,
  MAX_PANEL_PAIRS,
  parseFromPanel,
  parseToPanel,
} from "./panel-messages.js";

const row = { label: "You wrote", text: "login" };
const flag = { name: "Spelling", about: "Strong · line 8", rows: [row] };
const list = {
  kind: "flags",
  list: 1,
  page: "guide.md",
  summary: "1 flag",
  notes: [],
  note: "Only the first are listed.",
  review: undefined,
  flags: [flag],
  current: 0,
};
const longest = "a".repeat(1_000);
const long = `${longest}a`;

const withFlag = (change: object) => ({
  ...list,
  flags: [{ ...flag, ...change }],
});
const withRow = (change: object) => withFlag({ rows: [{ ...row, ...change }] });
const without = (value: object, key: string) =>
  Object.fromEntries(Object.entries(value).filter(([name]) => name !== key));
const BAD_NUMBERS = [-1, 1.5, NaN, Infinity, 2 ** 53, "1", null];

describe("parseToPanel", () => {
  it("returns a fresh copy with only the known fields", () => {
    const extra = {
      ...list,
      more: 1,
      flags: [{ ...flag, more: 1, rows: [{ ...row, more: 1 }] }],
    };
    const parsed = parseToPanel(extra);
    expect(parsed).toStrictEqual(list);
    expect(parseToPanel(list)).not.toBe(list);
    expect(
      parseToPanel({ kind: "message", text: "Hello", more: 1 }),
    ).toStrictEqual({ kind: "message", text: "Hello" });
    expect(
      parseToPanel({ kind: "current", list: 0, current: 5_000, more: 1 }),
    ).toStrictEqual({ kind: "current", list: 0, current: 5_000 });
  });

  it("reads a missing note or current as undefined", () => {
    const bare = without(without(list, "note"), "current");
    expect(parseToPanel(bare)).toStrictEqual({
      ...list,
      note: undefined,
      current: undefined,
    });
    expect(parseToPanel({ kind: "current", list: 2 })).toStrictEqual({
      kind: "current",
      list: 2,
      current: undefined,
    });
  });

  it("accepts everything at its limit", () => {
    const full = {
      ...list,
      page: longest,
      summary: longest,
      notes: [],
      note: longest,
      flags: Array.from({ length: MAX_PANEL_FLAGS }, () => ({
        name: longest,
        about: longest,
        rows: [row, row, row, { label: longest, text: longest }],
      })),
      current: MAX_PANEL_FLAGS - 1,
    };
    expect(parseToPanel(full)).toStrictEqual(full);
    expect(parseToPanel({ kind: "message", text: longest })).toBeDefined();
  });

  it.each<[string, unknown]>([
    ["nothing", undefined],
    ["null", null],
    ["a string", "flags"],
    ["a list", [list]],
    ["no kind", without(list, "kind")],
    ["another kind", { ...list, kind: "other" }],
    ["a message with no text", { kind: "message" }],
    ["a message with a number", { kind: "message", text: 1 }],
    ["a long message", { kind: "message", text: long }],
    ["no list number", without(list, "list")],
    ["no page", without(list, "page")],
    ["no summary", without(list, "summary")],
    ["no flags", without(list, "flags")],
    ["a long page", { ...list, page: long }],
    ["a long summary", { ...list, summary: long }],
    ["a long note", { ...list, note: long }],
    ["a null note", { ...list, note: null }],
    ["a number as page", { ...list, page: 3 }],
    ["flags not a list", { ...list, flags: { length: 0 } }],
    [
      "too many flags",
      { ...list, flags: Array(MAX_PANEL_FLAGS + 1).fill(flag) },
    ],
    ["a hole in the flags", { ...list, flags: new Array(1) }],
    ["a null flag", { ...list, flags: [null] }],
    ["a bad flag after a good one", { ...list, flags: [flag, null] }],
    ["no name", { ...list, flags: [without(flag, "name")] }],
    ["no about", { ...list, flags: [without(flag, "about")] }],
    ["no rows key", { ...list, flags: [without(flag, "rows")] }],
    ["a long name", withFlag({ name: long })],
    ["a long about", withFlag({ about: long })],
    ["rows not a list", withFlag({ rows: "row" })],
    ["no rows", withFlag({ rows: [] })],
    ["five rows", withFlag({ rows: [row, row, row, row, row] })],
    ["a null row", withFlag({ rows: [null] })],
    ["a bad row after a good one", withFlag({ rows: [row, null] })],
    ["no label", withFlag({ rows: [without(row, "label")] })],
    ["no text", withFlag({ rows: [without(row, "text")] })],
    ["a long label", withRow({ label: long })],
    ["a long text", withRow({ text: long })],
    ["a number as text", withRow({ text: 1 })],
    ["current past the end", { ...list, current: 1 }],
    ...BAD_NUMBERS.flatMap((bad): [string, unknown][] => [
      [`list ${String(bad)}`, { ...list, list: bad }],
      [`current ${String(bad)}`, { ...list, current: bad }],
      [`moved list ${String(bad)}`, { kind: "current", list: bad }],
      [`moved to ${String(bad)}`, { kind: "current", list: 1, current: bad }],
    ]),
    ["a move with no list", { kind: "current", current: 1 }],
  ])("refuses %s", (_what, value) => {
    expect(parseToPanel(value)).toBeUndefined();
  });
});

const example = { place: "a.md:2", folder: "docs", text: "Log in." };
const evidence = {
  apply: "Apply",
  dismiss: "Dismiss",
  choose: "Choose a term",
  counts: { heading: "Your docs", rows: [row] },
  examples: { heading: "Examples", note: "Finding...", lines: [example] },
};
const open = { kind: "evidence", list: 1, index: 0, evidence };

const withEvidence = (change: object) => ({
  ...open,
  evidence: { ...evidence, ...change },
});
const withCounts = (change: object) =>
  withEvidence({ counts: { ...evidence.counts, ...change } });
const withExamples = (change: object) =>
  withEvidence({ examples: { ...evidence.examples, ...change } });
const withExample = (change: object) =>
  withExamples({ lines: [{ ...example, ...change }] });

describe("parseToPanel with evidence", () => {
  it("returns a fresh copy with only the known fields", () => {
    const extra = {
      ...open,
      more: 1,
      evidence: {
        more: 1,
        apply: "Apply",
        dismiss: "Dismiss",
        choose: "Choose a term",
        counts: { ...evidence.counts, more: 1, rows: [{ ...row, more: 1 }] },
        examples: {
          ...evidence.examples,
          more: 1,
          lines: [{ ...example, more: 1 }],
        },
      },
    };
    expect(parseToPanel(extra)).toStrictEqual(open);
    expect(parseToPanel(open)).not.toBe(open);
  });

  it("reads a missing button or note as undefined", () => {
    const bare = withEvidence({
      examples: without(evidence.examples, "note"),
    });
    expect(
      parseToPanel({
        ...bare,
        evidence: without(
          without(without(bare.evidence, "apply"), "dismiss"),
          "choose",
        ),
      }),
    ).toStrictEqual({
      ...open,
      evidence: {
        ...evidence,
        apply: undefined,
        dismiss: undefined,
        choose: undefined,
        examples: { ...evidence.examples, note: undefined },
      },
    });
  });

  it("accepts everything at its limit", () => {
    expect(MAX_COUNT_ROWS).toBe(5);
    expect(MAX_EXAMPLE_LINES).toBe(5);
    const full = {
      ...open,
      evidence: {
        apply: longest,
        dismiss: longest,
        choose: longest,
        counts: {
          heading: longest,
          rows: Array.from({ length: 5 }, () => ({
            label: longest,
            text: longest,
          })),
        },
        examples: {
          heading: longest,
          note: longest,
          lines: Array.from({ length: 5 }, () => ({
            place: longest,
            folder: longest,
            text: longest,
          })),
        },
      },
    };
    expect(parseToPanel(full)).toStrictEqual(full);
  });

  it.each<[string, unknown]>([
    ["no list", without(open, "list")],
    ["no index", without(open, "index")],
    ["no evidence", without(open, "evidence")],
    ["null evidence", { ...open, evidence: null }],
    ["no counts", { ...open, evidence: without(evidence, "counts") }],
    ["no examples", { ...open, evidence: without(evidence, "examples") }],
    ["empty apply", withEvidence({ apply: "" })],
    ["long apply", withEvidence({ apply: long })],
    ["null apply", withEvidence({ apply: null })],
    ["a number as apply", withEvidence({ apply: 1 })],
    ["empty dismiss", withEvidence({ dismiss: "" })],
    ["long dismiss", withEvidence({ dismiss: long })],
    ["null dismiss", withEvidence({ dismiss: null })],
    ["a number as dismiss", withEvidence({ dismiss: 1 })],
    ["empty choose", withEvidence({ choose: "" })],
    ["long choose", withEvidence({ choose: long })],
    ["a number as choose", withEvidence({ choose: 1 })],
    ["null counts", withEvidence({ counts: null })],
    ["no counts heading", withCounts({ heading: undefined })],
    ["a long counts heading", withCounts({ heading: long })],
    ["no count rows", withCounts({ rows: undefined })],
    ["six count rows", withCounts({ rows: Array(6).fill(row) })],
    ["a bad count row", withCounts({ rows: [row, null] })],
    ["a long count", withCounts({ rows: [{ label: "a", text: long }] })],
    ["null examples", withEvidence({ examples: null })],
    ["no examples heading", withExamples({ heading: undefined })],
    ["a long examples heading", withExamples({ heading: long })],
    ["a long note", withExamples({ note: long })],
    ["a null note", withExamples({ note: null })],
    ["no lines", withExamples({ lines: undefined })],
    ["six lines", withExamples({ lines: Array(6).fill(example) })],
    ["a hole in the lines", withExamples({ lines: new Array(1) })],
    ["a bad line after a good one", withExamples({ lines: [example, null] })],
    ["no place", withExample({ place: undefined })],
    ["no folder", withExample({ folder: undefined })],
    ["no line text", withExample({ text: undefined })],
    ["a long place", withExample({ place: long })],
    ["a long folder", withExample({ folder: long })],
    ["a long line text", withExample({ text: long })],
    ...BAD_NUMBERS.flatMap((bad): [string, unknown][] => [
      [`list ${String(bad)}`, { ...open, list: bad }],
      [`index ${String(bad)}`, { ...open, index: bad }],
    ]),
  ])("refuses %s", (_what, value) => {
    expect(parseToPanel(value)).toBeUndefined();
  });
});

describe("parseFromPanel for the open flag", () => {
  it("returns a fresh copy with only the known fields", () => {
    expect(
      parseFromPanel({ kind: "apply", list: 3, index: 2, more: 1 }),
    ).toStrictEqual({ kind: "apply", list: 3, index: 2 });
    for (const number of [0, 4]) {
      expect(
        parseFromPanel({
          kind: "open",
          list: 3,
          index: 2,
          example: number,
          more: 1,
        }),
      ).toStrictEqual({ kind: "open", list: 3, index: 2, example: number });
    }
  });

  it.each<[string, unknown]>([
    ["apply with no list", { kind: "apply", index: 1 }],
    ["apply with no index", { kind: "apply", list: 1 }],
    ["open with no list", { kind: "open", index: 1, example: 0 }],
    ["open with no index", { kind: "open", list: 1, example: 0 }],
    ["open with no example", { kind: "open", list: 1, index: 0 }],
    ["example 5", { kind: "open", list: 1, index: 0, example: 5 }],
    ...BAD_NUMBERS.flatMap((bad): [string, unknown][] => [
      [`apply list ${String(bad)}`, { kind: "apply", list: bad, index: 0 }],
      [`apply index ${String(bad)}`, { kind: "apply", list: 0, index: bad }],
      [
        `open list ${String(bad)}`,
        { kind: "open", list: bad, index: 0, example: 0 },
      ],
      [
        `open index ${String(bad)}`,
        { kind: "open", list: 0, index: bad, example: 0 },
      ],
      [
        `example ${String(bad)}`,
        { kind: "open", list: 0, index: 0, example: bad },
      ],
    ]),
  ])("refuses %s", (_what, value) => {
    expect(parseFromPanel(value)).toBeUndefined();
  });
});

describe("parseFromPanel", () => {
  it("returns a fresh copy with only the known fields", () => {
    expect(parseFromPanel({ kind: "ready", more: 1 })).toStrictEqual({
      kind: "ready",
    });
    expect(
      parseFromPanel({ kind: "go", list: 3, index: 0, more: 1 }),
    ).toStrictEqual({ kind: "go", list: 3, index: 0 });
  });

  it.each<[string, unknown]>([
    ["nothing", undefined],
    ["null", null],
    ["a string", "ready"],
    ["no kind", {}],
    ["another kind", { kind: "other", list: 1, index: 1 }],
    ["no list", { kind: "go", index: 1 }],
    ["no index", { kind: "go", list: 1 }],
    ...BAD_NUMBERS.flatMap((bad): [string, unknown][] => [
      [`list ${String(bad)}`, { kind: "go", list: bad, index: 0 }],
      [`index ${String(bad)}`, { kind: "go", list: 0, index: bad }],
    ]),
  ])("refuses %s", (_what, value) => {
    expect(parseFromPanel(value)).toBeUndefined();
  });
});

const pair = {
  words: "click, select",
  about: "3 sentences, 10 pages",
  example: ["Click Save.", "Select Save."],
};
const pairs = {
  set: 1,
  question: { heading: "Same meaning?", pair: 0 },
  heading: "Suggested word pairs",
  answers: { yes: "Yes", no: "No", later: "Not now" },
  pairs: [pair],
};
const sent = { kind: "pairs", pairs };
const withPairs = (change: object) => ({
  ...sent,
  pairs: { ...pairs, ...change },
});
const withPair = (change: object) =>
  withPairs({ pairs: [{ ...pair, ...change }] });
const withQuestion = (change: object) =>
  withPairs({ question: { ...pairs.question, ...change } });
const withAnswers = (change: object) =>
  withPairs({ answers: { ...pairs.answers, ...change } });

describe("parseToPanel with word pairs", () => {
  it("returns a fresh copy with only the known fields", () => {
    const extra = {
      ...sent,
      more: 1,
      pairs: {
        ...pairs,
        more: 1,
        question: { ...pairs.question, more: 1 },
        answers: { ...pairs.answers, more: 1 },
        pairs: [{ ...pair, more: 1 }],
      },
    };
    expect(parseToPanel(extra)).toStrictEqual(sent);
    expect(parseToPanel(sent)).not.toBe(sent);
  });

  it("reads a missing question pair as undefined", () => {
    expect(
      parseToPanel(withPairs({ question: { heading: "Same?" }, pairs: [] })),
    ).toStrictEqual(
      withPairs({
        question: { heading: "Same?", pair: undefined },
        pairs: [],
      }),
    );
  });

  it("accepts everything at its limit", () => {
    expect(MAX_PANEL_PAIRS).toBe(500);
    expect(MAX_PAIR_EXAMPLES).toBe(2);
    const full = withPairs({
      question: { heading: longest, pair: MAX_PANEL_PAIRS - 1 },
      heading: longest,
      answers: { yes: longest, no: longest, later: longest },
      pairs: Array.from({ length: MAX_PANEL_PAIRS }, () => ({
        words: longest,
        about: longest,
        example: [longest, longest],
      })),
    });
    expect(parseToPanel(full)).toStrictEqual(full);
  });

  it.each<[string, unknown]>([
    ["no pairs part", { kind: "pairs" }],
    ["a null pairs part", { kind: "pairs", pairs: null }],
    ["no set", withPairs({ set: undefined })],
    ["no question", withPairs({ question: undefined })],
    ["no question heading", withQuestion({ heading: undefined })],
    ["a long question heading", withQuestion({ heading: long })],
    ["a question past the end", withQuestion({ pair: 1 })],
    ["no heading", withPairs({ heading: undefined })],
    ["a long heading", withPairs({ heading: long })],
    ["no answers", withPairs({ answers: undefined })],
    ["no yes", withAnswers({ yes: undefined })],
    ["an empty yes", withAnswers({ yes: "" })],
    ["an empty no", withAnswers({ no: "" })],
    ["an empty later", withAnswers({ later: "" })],
    ["a long later", withAnswers({ later: long })],
    ["pairs not a list", withPairs({ pairs: {} })],
    ["too many pairs", withPairs({ pairs: Array(501).fill(pair) })],
    ["a bad pair after a good one", withPairs({ pairs: [pair, null] })],
    ["no words", withPair({ words: undefined })],
    ["long words", withPair({ words: long })],
    ["no about", withPair({ about: undefined })],
    ["a long about", withPair({ about: long })],
    ["no example list", withPair({ example: undefined })],
    ["three examples", withPair({ example: ["a", "b", "c"] })],
    ["a long example", withPair({ example: [long] })],
    ["a number as example", withPair({ example: [1] })],
    ...BAD_NUMBERS.flatMap((bad): [string, unknown][] => [
      [`set ${String(bad)}`, withPairs({ set: bad })],
      [`question ${String(bad)}`, withQuestion({ pair: bad })],
    ]),
  ])("refuses %s", (_what, value) => {
    expect(parseToPanel(value)).toBeUndefined();
  });
});

const answer = { kind: "answer", set: 2, pair: 499, answer: "yes" };

describe("parseFromPanel for what a writer decides", () => {
  it("returns a fresh copy with only the known fields", () => {
    expect(
      parseFromPanel({ kind: "dismiss", list: 3, index: 2, more: 1 }),
    ).toStrictEqual({ kind: "dismiss", list: 3, index: 2 });
    for (const word of ["yes", "no", "later"]) {
      expect(
        parseFromPanel({ ...answer, answer: word, more: 1 }),
      ).toStrictEqual({ ...answer, answer: word });
    }
  });

  it.each<[string, unknown]>([
    ["dismiss with no list", { kind: "dismiss", index: 1 }],
    ["dismiss with no index", { kind: "dismiss", list: 1 }],
    ["no set", without(answer, "set")],
    ["no pair", without(answer, "pair")],
    ["no answer", without(answer, "answer")],
    ["another answer", { ...answer, answer: "maybe" }],
    ["pair 500", { ...answer, pair: 500 }],
    ...BAD_NUMBERS.flatMap((bad): [string, unknown][] => [
      [`dismiss list ${String(bad)}`, { kind: "dismiss", list: bad, index: 0 }],
      [
        `dismiss index ${String(bad)}`,
        { kind: "dismiss", list: 0, index: bad },
      ],
      [`set ${String(bad)}`, { ...answer, set: bad }],
      [`pair ${String(bad)}`, { ...answer, pair: bad }],
    ]),
  ])("refuses %s", (_what, value) => {
    expect(parseFromPanel(value)).toBeUndefined();
  });
});

describe("the button that reviews all fixes", () => {
  const list = {
    kind: "flags",
    list: 1,
    page: "guide.md",
    summary: "",
    notes: [],
    note: undefined,
    review: "Review all fixes (6)",
    flags: [],
    current: undefined,
  };

  it("has its words, or none", () => {
    expect(parseToPanel(list)).toStrictEqual(list);
    const none = { ...list, review: undefined };
    expect(parseToPanel(none)).toStrictEqual(none);
  });

  it.each([null, "", 6, ["Review"], "x".repeat(1_001)])(
    "refuses the words %s",
    (review) => {
      expect(parseToPanel({ ...list, review })).toBeUndefined();
    },
  );

  it("posts the list it was on", () => {
    expect(parseFromPanel({ kind: "review", list: 3, more: 1 })).toStrictEqual({
      kind: "review",
      list: 3,
    });
  });

  it.each([undefined, -1, 1.5, "1"])("refuses the list %s", (number) => {
    expect(parseFromPanel({ kind: "review", list: number })).toBeUndefined();
  });
});

describe("the notes of a list of flags", () => {
  const list = {
    kind: "flags",
    list: 1,
    page: "guide.md",
    summary: "",
    notes: ["one"],
    note: undefined,
    review: undefined,
    flags: [],
    current: undefined,
  };

  it("accepts up to 20 lines", () => {
    const notes = Array.from({ length: 20 }, () => "a".repeat(1_000));
    expect(parseToPanel({ ...list, notes })).toStrictEqual({ ...list, notes });
  });

  it.each([
    undefined,
    "one",
    [1],
    ["a".repeat(1_001)],
    Array.from({ length: 21 }, () => "a"),
  ])("refuses the notes %j", (notes) => {
    expect(parseToPanel({ ...list, notes })).toBeUndefined();
  });
});

describe("the message that asks to choose a term", () => {
  it("holds the list and the flag, and nothing else", () => {
    const value = { kind: "choose", list: 3, index: 2 };
    expect(parseFromPanel({ ...value, word: "x" })).toStrictEqual(value);
    expect(parseFromPanel({ kind: "choose", list: 3 })).toBeUndefined();
  });
});
