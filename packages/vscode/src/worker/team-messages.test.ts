import { describe, expect, it } from "vitest";
import {
  isCheck,
  MAX_PAIRS,
  MAX_SWITCHED_OFF,
  parsePair,
  parseTeamReply,
  parseTeamRequest,
} from "./team-messages.js";

const LONGEST_PATH = "a".repeat(32_768);
const NUL = String.fromCodePoint(0);
const SHOWN = "s".repeat(1_000);
const LONGEST_ID = "a".repeat(64);
const LONGEST_CHECK = `${"a".repeat(63)}.${"b".repeat(64)}`;

function without(value: object, key: string): object {
  return Object.fromEntries(
    Object.entries(value).filter(([name]) => name !== key),
  );
}

const NOT_OBJECTS = [undefined, null, 1, "text", true, []];
const BAD_PATHS = ["", `a${NUL}b`, `${LONGEST_PATH}a`, 1, null, ["a"]];
const BAD_COUNTS = [
  -1,
  1.5,
  Number.MAX_SAFE_INTEGER + 1,
  Number.NaN,
  Number.POSITIVE_INFINITY,
  "1",
  null,
];
const BAD_IDS = [
  "",
  `${LONGEST_ID}a`,
  "Click",
  "a_b",
  "a b",
  "a.b",
  "-a",
  "a-",
  "a--b",
  "../a",
  `a${NUL}`,
  1,
  null,
  ["a"],
];
const BAD_TWOS = [
  undefined,
  null,
  "ab",
  { 0: "a", 1: "b", length: 2 },
  [],
  ["a"],
  ["a", "b", "c"],
  ["a", ""],
  ["", "b"],
  ["a", `${SHOWN}s`],
  [`${SHOWN}s`, "b"],
  ["a", 1],
  [null, "b"],
  new Array<string>(2),
];
const BAD_CHECKS = [
  "",
  "term",
  "a.b.c.d.e",
  `${LONGEST_CHECK}b`,
  "Term.a",
  "term.A",
  "term..a",
  "term.a.",
  ".term.a",
  "term.a b",
  "term.a_b",
  "term.-a",
  "term.a--b",
  "term.a\n",
  `term.a${NUL}`,
  1,
  null,
  ["term.a"],
];

const dismiss = {
  kind: "dismiss",
  id: 1,
  folder: "/docs",
  check: "term.sign-in",
};
const pairs = {
  kind: "pairs",
  id: 2,
  folder: "/docs",
  page: { file: "/docs/a.md", text: "Click Save." },
};
const answer = {
  kind: "answer",
  id: 3,
  folder: "/docs",
  pair: "click-select",
  words: ["click", "select"],
  answer: "yes",
};

describe("isCheck", () => {
  const good = ["term.sign-in", "a.b", "a1.b-2.c.d", LONGEST_CHECK];

  it("takes 2 to 4 parts, up to 128 characters", () => {
    expect(LONGEST_CHECK).toHaveLength(128);
    for (const value of good) expect(isCheck(value)).toBe(true);
    for (const value of BAD_CHECKS) expect(isCheck(value)).toBe(false);
  });
});

describe("parseTeamRequest", () => {
  const refused = (value: object) => {
    expect(parseTeamRequest(value)).toBeUndefined();
  };

  it("accepts each request, at the limits too", () => {
    const top = { id: Number.MAX_SAFE_INTEGER, folder: LONGEST_PATH };
    for (const value of [
      dismiss,
      { ...dismiss, ...top, check: LONGEST_CHECK },
      pairs,
      { ...pairs, ...top, page: { file: LONGEST_PATH, text: "" } },
      // No limit on the text: the engine answers for a page that is too big.
      { ...pairs, page: { file: "a", text: "a".repeat(5_000_000) } },
      { ...pairs, page: undefined },
      answer,
      { ...answer, ...top, pair: LONGEST_ID, words: [SHOWN, SHOWN] },
      { ...answer, id: 0, answer: "no" },
    ]) {
      expect(parseTeamRequest(value)).toStrictEqual(value);
    }
  });

  it("reads pairs with no page as no page", () => {
    expect(parseTeamRequest(without(pairs, "page"))).toStrictEqual({
      ...pairs,
      page: undefined,
    });
  });

  it("builds fresh copies without extra keys", () => {
    for (const value of [dismiss, pairs, answer]) {
      const parsed = parseTeamRequest({ ...value, more: 1 });
      expect(parsed).toStrictEqual(value);
      expect(parseTeamRequest(value)).not.toBe(value);
    }
    const padded = { ...pairs, page: { ...pairs.page, more: 1 } };
    expect(parseTeamRequest(padded)).toStrictEqual(pairs);
    const page = parseTeamRequest(pairs);
    expect(page?.kind === "pairs" && page.page).not.toBe(pairs.page);
    const words = parseTeamRequest(answer);
    expect(words?.kind === "answer" && words.words).not.toBe(answer.words);
  });

  it("refuses a missing field", () => {
    for (const key of Object.keys(dismiss)) refused(without(dismiss, key));
    for (const key of ["kind", "id", "folder"]) refused(without(pairs, key));
    for (const key of Object.keys(answer)) refused(without(answer, key));
  });

  it("refuses a wrong id, folder or kind", () => {
    for (const value of [dismiss, pairs, answer]) {
      for (const id of BAD_COUNTS) refused({ ...value, id });
      for (const folder of BAD_PATHS) refused({ ...value, folder });
      for (const kind of ["index", "other", "dismiss-reply", "", 1]) {
        refused({ ...value, kind });
      }
    }
  });

  it("refuses a wrong check", () => {
    for (const check of BAD_CHECKS) refused({ ...dismiss, check });
  });

  it("refuses a wrong page", () => {
    for (const page of [
      null,
      1,
      "text",
      [],
      {},
      without(pairs.page, "file"),
      without(pairs.page, "text"),
      { ...pairs.page, text: 1 },
      ...BAD_PATHS.map((file) => ({ ...pairs.page, file })),
    ]) {
      refused({ ...pairs, page });
    }
  });

  it("refuses a wrong pair, words or answer", () => {
    for (const pair of BAD_IDS) refused({ ...answer, pair });
    for (const words of BAD_TWOS) refused({ ...answer, words });
    for (const given of ["Yes", "not-now", "", true, undefined]) {
      refused({ ...answer, answer: given });
    }
  });
});

const failed = { kind: "failed", problem: "other", errorName: "TypeError" };

function accepted(kind: string, outcome: unknown): void {
  expect(parseTeamReply(kind, 4, outcome)).toStrictEqual({
    kind,
    id: 4,
    outcome,
  });
}

function refusedReply(kind: string, outcome: unknown): void {
  expect(parseTeamReply(kind, 4, outcome)).toBeUndefined();
}

describe("parseTeamReply", () => {
  it("refuses another kind of reply, or an outcome that is no object", () => {
    for (const kind of ["index-reply", "dismiss", "", undefined, 1]) {
      expect(parseTeamReply(kind, 4, { kind: "refused" })).toBeUndefined();
    }
    for (const kind of ["dismiss-reply", "pairs-reply", "answer-reply"]) {
      for (const outcome of [...NOT_OBJECTS, {}, { kind: "other" }]) {
        refusedReply(kind, outcome);
      }
      accepted(kind, failed);
      refusedReply(kind, without(failed, "problem"));
      refusedReply(kind, { ...failed, errorName: "text from a repo" });
    }
  });
});

describe("parseTeamReply for a dismissal", () => {
  const saved = { kind: "saved", total: 5, hiddenFrom: 5 };

  it("accepts every outcome, at the limits too, without extra keys", () => {
    const most = Number.MAX_SAFE_INTEGER;
    for (const outcome of [
      saved,
      { kind: "saved", total: 0, hiddenFrom: most },
      { kind: "saved", total: most, hiddenFrom: 0 },
      { kind: "team-choice" },
      { kind: "no-writer-name" },
      { kind: "refused" },
    ]) {
      accepted("dismiss-reply", outcome);
      expect(
        parseTeamReply("dismiss-reply", 4, { ...outcome, more: 1 }),
      ).toStrictEqual({ kind: "dismiss-reply", id: 4, outcome });
    }
  });

  it("refuses a missing or wrong count", () => {
    for (const key of ["total", "hiddenFrom"]) {
      refusedReply("dismiss-reply", without(saved, key));
      for (const count of [...BAD_COUNTS, undefined]) {
        refusedReply("dismiss-reply", { ...saved, [key]: count });
      }
    }
  });
});

const pair = {
  id: "click-select",
  words: ["click", "select"],
  sentences: { count: 4, docs: 3, example: ["Click Save.", "Select Save."] },
  edits: 2,
};
const bare = { ...pair, sentences: undefined, edits: undefined };
const fullest = {
  id: LONGEST_ID,
  words: [SHOWN, SHOWN],
  sentences: {
    count: Number.MAX_SAFE_INTEGER,
    docs: 0,
    example: [SHOWN, SHOWN],
  },
  edits: Number.MAX_SAFE_INTEGER,
};

describe("parsePair", () => {
  const refused = (value: unknown) => {
    expect(parsePair(value)).toBeUndefined();
  };
  const withSentences = (changed: object) => ({
    ...pair,
    sentences: { ...pair.sentences, ...changed },
  });

  it("accepts a pair, with and without its parts, at the limits too", () => {
    for (const value of [
      pair,
      bare,
      fullest,
      { ...pair, edits: 0 },
      withSentences({ example: undefined }),
    ]) {
      expect(parsePair(value)).toStrictEqual(value);
    }
    expect(
      parsePair(without(without(pair, "sentences"), "edits")),
    ).toStrictEqual(bare);
    expect(
      parsePair({
        ...pair,
        sentences: without(pair.sentences, "example"),
      }),
    ).toStrictEqual(withSentences({ example: undefined }));
  });

  it("builds fresh copies without extra keys", () => {
    const parsed = parsePair({ ...withSentences({ more: 1 }), more: 1 });
    expect(parsed).toStrictEqual(pair);
    expect(parsed?.words).not.toBe(pair.words);
    expect(parsed?.sentences).not.toBe(pair.sentences);
    expect(parsed?.sentences?.example).not.toBe(pair.sentences.example);
  });

  it("refuses a wrong field", () => {
    for (const value of NOT_OBJECTS) refused(value);
    for (const key of ["id", "words"]) refused(without(pair, key));
    for (const id of BAD_IDS) refused({ ...pair, id });
    for (const words of BAD_TWOS) refused({ ...pair, words });
    for (const edits of BAD_COUNTS) refused({ ...pair, edits });
    for (const sentences of [null, 1, "text", [], {}]) {
      refused({ ...pair, sentences });
    }
    for (const key of ["count", "docs"]) {
      refused({ ...pair, sentences: without(pair.sentences, key) });
      for (const count of [...BAD_COUNTS, undefined]) {
        refused(withSentences({ [key]: count }));
      }
    }
    for (const example of BAD_TWOS) {
      if (example !== undefined) refused(withSentences({ example }));
    }
  });
});

describe("parseTeamReply for word pairs", () => {
  const found = (list: unknown, onPage: unknown) => ({
    kind: "found",
    pairs: list,
    onPage,
  });
  const three = [pair, bare, pair];
  const most = Array.from({ length: MAX_PAIRS }, () => bare);
  const places = most.map((_pair, place) => place);

  it("accepts none, some, and the most there can be", () => {
    expect(MAX_PAIRS).toBe(500);
    accepted("pairs-reply", found([], []));
    accepted("pairs-reply", found(three, []));
    accepted("pairs-reply", found(three, [0, 2]));
    accepted("pairs-reply", found(three, [0, 1, 2]));
    accepted("pairs-reply", found(most, places));
  });

  it("builds fresh copies without extra keys", () => {
    const list = [{ ...pair, more: 1 }];
    const onPage = [0];
    const parsed = parseTeamReply("pairs-reply", 4, {
      ...found(list, onPage),
      more: 1,
    });
    expect(parsed?.outcome).toStrictEqual(found([pair], [0]));
    if (parsed?.kind !== "pairs-reply" || parsed.outcome.kind !== "found") {
      throw new Error("Not the pairs that were found.");
    }
    expect(parsed.outcome.pairs).not.toBe(list);
    expect(parsed.outcome.onPage).not.toBe(onPage);
  });

  it("refuses a list that is too long or holds a bad pair", () => {
    for (const list of [
      [...most, bare],
      [pair, { ...pair, id: "A" }],
      new Array<unknown>(1),
      "text",
      { length: 0 },
      undefined,
    ]) {
      refusedReply("pairs-reply", found(list, []));
    }
    refusedReply("pairs-reply", without(found([], []), "pairs"));
    refusedReply("pairs-reply", without(found([], []), "onPage"));
  });

  it("refuses a place outside the pairs, or out of order", () => {
    for (const onPage of [
      [3],
      [0, 3],
      [-1],
      [0.5],
      ["0"],
      [1, 0],
      [1, 1],
      [0, 1, 2, 2],
      new Array<number>(1),
      "0",
      undefined,
    ]) {
      refusedReply("pairs-reply", found(three, onPage));
    }
    refusedReply("pairs-reply", found([], [0]));
  });
});

describe("parseTeamReply for an answer", () => {
  const group = { id: "log-in", words: ["log in", "sign in"] };
  const fullGroup = {
    id: LONGEST_ID,
    words: Array.from({ length: 40 }, () => SHOWN),
  };
  const saved = (switchedOff: unknown) => ({ kind: "saved", switchedOff });
  const refused = (outcome: unknown) => {
    refusedReply("answer-reply", outcome);
  };

  it("accepts every outcome, at the limits too", () => {
    expect(MAX_SWITCHED_OFF).toBe(20);
    accepted("answer-reply", saved([]));
    accepted("answer-reply", saved([group, { id: "a", words: [] }]));
    accepted(
      "answer-reply",
      saved(Array.from({ length: MAX_SWITCHED_OFF }, () => fullGroup)),
    );
    for (const kind of ["gone", "id-taken", "refused"]) {
      accepted("answer-reply", { kind });
      expect(
        parseTeamReply("answer-reply", 4, { kind, more: 1 })?.outcome,
      ).toStrictEqual({ kind });
    }
  });

  it("builds fresh copies without extra keys", () => {
    const list = [{ ...group, more: 1 }];
    const parsed = parseTeamReply("answer-reply", 4, {
      ...saved(list),
      more: 1,
    });
    expect(parsed?.outcome).toStrictEqual(saved([group]));
    if (parsed?.kind !== "answer-reply" || parsed.outcome.kind !== "saved") {
      throw new Error("Not a saved answer.");
    }
    expect(parsed.outcome.switchedOff).not.toBe(list);
    expect(parsed.outcome.switchedOff[0]?.words).not.toBe(group.words);
  });

  it("refuses a missing or long list, or a wrong group", () => {
    refused({ kind: "saved" });
    for (const list of [
      undefined,
      "text",
      Array.from({ length: MAX_SWITCHED_OFF + 1 }, () => group),
      new Array<unknown>(1),
    ]) {
      refused(saved(list));
    }
    for (const bad of [
      ...NOT_OBJECTS,
      without(group, "id"),
      without(group, "words"),
      ...BAD_IDS.map((id) => ({ ...group, id })),
      { ...group, words: "log in" },
      { ...group, words: Array.from({ length: 41 }, () => "a") },
      { ...group, words: ["a", `${SHOWN}s`] },
      { ...group, words: ["a", 1] },
    ]) {
      refused(saved([group, bad]));
    }
  });
});

describe("the messages about branches", () => {
  const base = { id: 1, folder: "/docs" };

  it("accepts both requests", () => {
    for (const value of [
      { kind: "branches", ...base },
      { kind: "choose-branch", ...base, branch: "main" },
    ]) {
      expect(parseTeamRequest(value)).toStrictEqual(value);
    }
  });

  it.each([undefined, 1, "", "a b", "[x](command:y)", "a".repeat(256)])(
    "refuses the chosen branch %j",
    (branch) => {
      const value = { kind: "choose-branch", ...base, branch };
      expect(parseTeamRequest(value)).toBeUndefined();
    },
  );

  const failed = { kind: "failed", problem: "other", errorName: undefined };
  const many = (count: number) => Array.from({ length: count }, () => "a");

  it.each<[string, unknown]>([
    ["branches-reply", { kind: "branches", names: [] }],
    ["branches-reply", { kind: "branches", names: many(1_000) }],
    ["branches-reply", failed],
    ["choose-branch-reply", { kind: "saved" }],
    ["choose-branch-reply", { kind: "refused" }],
    ["choose-branch-reply", failed],
  ])("accepts a %s of %j", (kind, outcome) => {
    expect(parseTeamReply(kind, 1, outcome)).toStrictEqual({
      kind,
      id: 1,
      outcome,
    });
  });

  it.each<[string, unknown]>([
    ["branches-reply", {}],
    ["branches-reply", { kind: "branches" }],
    ["branches-reply", { kind: "branches", names: "main" }],
    ["branches-reply", { kind: "branches", names: [1] }],
    ["branches-reply", { kind: "branches", names: ["a b"] }],
    ["branches-reply", { kind: "branches", names: many(1_001) }],
    ["branches-reply", { kind: "saved" }],
    ["choose-branch-reply", {}],
    ["choose-branch-reply", { kind: "gone" }],
    ["choose-branch-reply", { kind: "failed" }],
  ])("refuses a %s of %j", (kind, outcome) => {
    expect(parseTeamReply(kind, 1, outcome)).toBeUndefined();
  });
});

describe("the messages about terms", () => {
  const base = { id: 1, folder: "/docs" };

  it("accepts the requests", () => {
    for (const value of [
      { kind: "terms", ...base, group: undefined },
      { kind: "terms", ...base, group: "log-in" },
      { kind: "choose-term", ...base, group: "a", word: "b" },
      { kind: "choose-term", ...base, group: "a", word: undefined },
    ]) {
      expect(parseTeamRequest(value)).toStrictEqual(value);
    }
  });

  it.each([
    { kind: "terms", group: "A" },
    { kind: "terms", group: "a".repeat(65) },
    { kind: "choose-term", word: "b" },
    { kind: "choose-term", group: "a.b", word: "b" },
    { kind: "choose-term", group: "a", word: "" },
    { kind: "choose-term", group: "a", word: 1 },
    { kind: "choose-term", group: "a", word: "b".repeat(1_001) },
  ])("refuses the request %#", (value) => {
    expect(parseTeamRequest({ ...base, ...value })).toBeUndefined();
  });

  const word = { word: "a", docs: 0 };
  const group = { id: "a", words: [word], chosen: undefined };
  const groups = (value: unknown) => ({ kind: "terms", groups: value });
  const failed = { kind: "failed", problem: "other", errorName: undefined };
  const many = <T>(count: number, item: T) =>
    Array.from({ length: count }, () => item);

  it.each<[string, unknown]>([
    ["terms-reply", groups([])],
    ["terms-reply", groups(many(1_000, group))],
    ["terms-reply", groups([{ ...group, chosen: "a" }])],
    ["terms-reply", failed],
    ["choose-term-reply", { kind: "saved" }],
    ["choose-term-reply", { kind: "unchanged" }],
    ["choose-term-reply", { kind: "refused" }],
    ["choose-term-reply", failed],
  ])("accepts a %s %#", (kind, outcome) => {
    expect(parseTeamReply(kind, 1, outcome)).toStrictEqual({
      kind,
      id: 1,
      outcome,
    });
  });

  it.each<[string, unknown]>([
    ["terms-reply", {}],
    ["terms-reply", groups(many(1_001, group))],
    ["terms-reply", groups([{ ...group, id: "A" }])],
    ["terms-reply", groups([{ ...group, words: many(41, word) }])],
    ["terms-reply", groups([{ ...group, words: [{ word: "", docs: 1 }] }])],
    ["terms-reply", groups([{ ...group, words: [{ word: "a", docs: -1 }] }])],
    [
      "terms-reply",
      groups([{ ...group, words: [{ word: "a".repeat(1_001), docs: 1 }] }]),
    ],
    ["terms-reply", groups([{ ...group, chosen: 1 }])],
    ["choose-term-reply", { kind: "gone" }],
    ["choose-term-reply", { kind: "failed" }],
  ])("refuses a %s %#", (kind, outcome) => {
    expect(parseTeamReply(kind, 1, outcome)).toBeUndefined();
  });
});
