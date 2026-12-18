import { describe, expect, it } from "vitest";
import { MAX_CANDIDATE_PAIRS, MAX_SWAP_EXAMPLES } from "./history-model.js";
import { parseSwapEvidence, parseSwapResult } from "./parse-swaps.js";

const A = "aa".repeat(20);

function place(): Record<string, unknown> {
  return { commit: A, path: "docs/a.md", line: 3 };
}

function direction(): Record<string, unknown> {
  return { from: "login", to: "log in", swaps: 2, commits: 1, newestTime: 100 };
}

function evidence(): Record<string, unknown> {
  return { directions: [direction()], commits: 1, examples: [place()] };
}

function group(id = "login"): Record<string, unknown> {
  return { groupId: id, ...evidence() };
}

function candidate(a = "alpha", b = "beta"): Record<string, unknown> {
  return { words: [a, b], ...evidence() };
}

function result(): Record<string, unknown> {
  return {
    groups: [group()],
    candidates: [candidate()],
    pairsOverLimit: 4,
    inCode: 2,
    inMarkup: 3,
  };
}

/** A valid result with one part changed. */
function withChange(change: Record<string, unknown>): unknown {
  return { ...result(), ...change };
}

describe("parseSwapResult", () => {
  it("round-trips a valid result through JSON", () => {
    const value = result();
    expect(parseSwapResult(JSON.parse(JSON.stringify(value)))).toEqual(value);
  });

  it("accepts an empty result and empty examples", () => {
    const empty = {
      groups: [],
      candidates: [],
      pairsOverLimit: 0,
      inCode: 0,
      inMarkup: 0,
    };
    expect(parseSwapResult(empty)).toEqual(empty);
    expect(
      parseSwapResult(withChange({ groups: [{ ...group(), examples: [] }] })),
    ).toBeDefined();
  });

  it("builds a new object and keeps the order as stored", () => {
    const value = withChange({
      candidates: [candidate("b", "c"), candidate("a", "b")],
    });
    const parsed = parseSwapResult(value);
    expect(parsed).not.toBe(value);
    expect(parsed?.candidates.map((pair) => pair.words[0])).toEqual(["b", "a"]);
  });

  it("accepts the limits", () => {
    const max = "x".repeat(200);
    const edge = {
      groups: [{ ...group("g".repeat(64)) }],
      candidates: [
        {
          words: ["a".repeat(200), "b".repeat(200)],
          directions: [{ ...direction(), from: max, to: "y" }],
          commits: 1,
          examples: Array.from({ length: MAX_SWAP_EXAMPLES }, place),
        },
      ],
      pairsOverLimit: Number.MAX_SAFE_INTEGER,
      inCode: Number.MAX_SAFE_INTEGER,
      inMarkup: Number.MAX_SAFE_INTEGER,
    };
    expect(parseSwapResult(edge)).toBeDefined();
  });

  const bad: readonly (readonly [string, unknown])[] = [
    ["null", null],
    ["an array", []],
    ["a string", "x"],
    ["a number", 5],
    ["an extra top-level key", withChange({ extra: 1 })],
    ["a missing top-level key", { groups: [], candidates: [], inCode: 0 }],
    [
      "no inMarkup (a result stored before markup was left out)",
      {
        groups: [],
        candidates: [],
        pairsOverLimit: 0,
        inCode: 0,
      },
    ],
    ["a duplicate group", withChange({ groups: [group(), group()] })],
    ["an empty group id", withChange({ groups: [group("")] })],
    [
      "a 65-character group id",
      withChange({ groups: [group("g".repeat(65))] }),
    ],
    ["a numeric group id", withChange({ groups: [group(5 as never)] })],
    ["groups not an array", withChange({ groups: {} })],
    [
      "unsorted words",
      withChange({ candidates: [candidate("beta", "alpha")] }),
    ],
    ["equal words", withChange({ candidates: [candidate("a", "a")] })],
    [
      "three words",
      withChange({
        candidates: [{ ...candidate(), words: ["a", "b", "c"] }],
      }),
    ],
    ["an empty word", withChange({ candidates: [candidate("", "a")] })],
    [
      "a NUL in the first word",
      withChange({ candidates: [candidate("a\u0000", "b")] }),
    ],
    [
      "a NUL in the second word",
      withChange({ candidates: [candidate("a", "b\u0000c")] }),
    ],
    [
      "a 201-character word",
      withChange({ candidates: [candidate("a", "b".repeat(201))] }),
    ],
    [
      "a duplicate pair",
      withChange({ candidates: [candidate(), candidate()] }),
    ],
    ["pairsOverLimit negative", withChange({ pairsOverLimit: -1 })],
    ["pairsOverLimit fractional", withChange({ pairsOverLimit: 1.5 })],
    ["pairsOverLimit unsafe", withChange({ pairsOverLimit: 2 ** 53 })],
    ["inCode a string", withChange({ inCode: "1" })],
    ["inCode NaN", withChange({ inCode: Number.NaN })],
    ["inMarkup a string", withChange({ inMarkup: "1" })],
    ["inMarkup NaN", withChange({ inMarkup: Number.NaN })],
    ["inMarkup negative", withChange({ inMarkup: -1 })],
    ["inMarkup fractional", withChange({ inMarkup: 1.5 })],
    ["inMarkup unsafe", withChange({ inMarkup: 2 ** 53 })],
  ];

  it.each(bad)("gives undefined for %s", (_name, value) => {
    expect(parseSwapResult(value)).toBeUndefined();
  });

  /** A result whose one group has this evidence change. */
  function groupWith(change: Record<string, unknown>): unknown {
    return withChange({ groups: [{ ...group(), ...change }] });
  }

  /** A result whose one group has this direction change. */
  function directionWith(change: Record<string, unknown>): unknown {
    return groupWith({ directions: [{ ...direction(), ...change }] });
  }

  /** A result whose one group has this example change. */
  function placeWith(change: Record<string, unknown>): unknown {
    return groupWith({ examples: [{ ...place(), ...change }] });
  }

  const badEvidence: readonly (readonly [string, unknown])[] = [
    [
      "too many examples",
      groupWith({
        examples: Array.from({ length: MAX_SWAP_EXAMPLES + 1 }, place),
      }),
    ],
    ["no directions", groupWith({ directions: [] })],
    [
      "1,001 directions",
      groupWith({ directions: Array.from({ length: 1001 }, direction) }),
    ],
    ["commits 0", groupWith({ commits: 0 })],
    ["commits fractional", groupWith({ commits: 1.5 })],
    ["commits unsafe", groupWith({ commits: 2 ** 53 })],
    ["an extra evidence key", groupWith({ extra: 1 })],
    ["a missing evidence key", groupWith({ examples: undefined })],
    ["from empty", directionWith({ from: "" })],
    ["to too long", directionWith({ to: "x".repeat(201) })],
    ["from equal to to", directionWith({ to: "login" })],
    ["swaps 0", directionWith({ swaps: 0 })],
    ["commits above swaps", directionWith({ swaps: 1, commits: 2 })],
    ["direction commits 0", directionWith({ commits: 0 })],
    ["negative newestTime", directionWith({ newestTime: -1 })],
    ["fractional newestTime", directionWith({ newestTime: 0.5 })],
    ["unsafe swaps", directionWith({ swaps: 2 ** 53 })],
    ["an extra direction key", directionWith({ extra: 1 })],
    ["a bad commit id", placeWith({ commit: "abc" })],
    ["an upper-case commit id", placeWith({ commit: "AA".repeat(20) })],
    ["an empty path", placeWith({ path: "" })],
    ["a 4,097-character path", placeWith({ path: "p".repeat(4097) })],
    ["line 0", placeWith({ line: 0 })],
    ["a fractional line", placeWith({ line: 1.5 })],
    ["an extra example key", placeWith({ extra: 1 })],
    [
      "an extra candidate key",
      withChange({ candidates: [{ ...candidate(), extra: 1 }] }),
    ],
  ];

  it.each(badEvidence)("gives undefined for %s", (_name, value) => {
    expect(parseSwapResult(value)).toBeUndefined();
  });

  it("gives undefined for a __proto__ key in a group or candidate", () => {
    const proto = JSON.parse('{"__proto__":{"x":1}}') as Record<
      string,
      unknown
    >;
    expect(
      parseSwapResult(withChange({ groups: [{ ...group(), ...proto }] })),
    ).toBeUndefined();
    const text = JSON.stringify(result()).replace(
      '"words":',
      '"__proto__":{"x":1},"words":',
    );
    expect(parseSwapResult(JSON.parse(text))).toBeUndefined();
  });

  it("limits the groups and candidates by count", () => {
    const groups = (n: number): unknown[] =>
      Array.from({ length: n }, (_, i) => group(`g${String(i)}`));
    expect(
      parseSwapResult(withChange({ groups: groups(10_000) })),
    ).toBeDefined();
    expect(
      parseSwapResult(withChange({ groups: groups(10_001) })),
    ).toBeUndefined();
    const pairs = (n: number): unknown[] =>
      Array.from({ length: n }, (_, i) =>
        candidate(`a${String(i)}`, `b${String(i)}`),
      );
    expect(
      parseSwapResult(withChange({ candidates: pairs(MAX_CANDIDATE_PAIRS) })),
    ).toBeDefined();
    expect(
      parseSwapResult(
        withChange({ candidates: pairs(MAX_CANDIDATE_PAIRS + 1) }),
      ),
    ).toBeUndefined();
  });
});

describe("parseSwapEvidence", () => {
  it("reads exactly the evidence keys", () => {
    const value = evidence();
    expect(parseSwapEvidence(JSON.parse(JSON.stringify(value)))).toEqual(value);
  });

  it.each([
    ["an extra key", { ...evidence(), words: ["a", "b"] }],
    ["a missing key", { directions: [direction()], commits: 1 }],
    ["no directions", { ...evidence(), directions: [] }],
    ["commits zero", { ...evidence(), commits: 0 }],
    [
      "a bad place",
      { ...evidence(), examples: [{ ...place(), commit: "--all" }] },
    ],
    ["an array", []],
    ["null", null],
    ["a string", "x"],
  ])("gives undefined for %s", (_name, value) => {
    expect(parseSwapEvidence(value)).toBeUndefined();
  });
});
