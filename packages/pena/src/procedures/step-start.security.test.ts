import { expectLinearTime } from "@tulis/testkit";
import { describe, it } from "vitest";
import { tagSentence } from "../language/tag-tokens.js";
import type { Token } from "../language/tokens.js";
import { stepStart } from "./step-start.js";

/** Builds a Token for each space-separated piece; "," is punctuation. */
function tokensOf(pieces: readonly string[]): Token[] {
  const tokens: Token[] = [];
  let at = 0;
  for (const piece of pieces) {
    tokens.push({
      text: piece,
      kind: piece === "," ? "punctuation" : "word",
      placeholder: undefined,
      maskedStart: at,
      maskedEnd: at + piece.length,
      source: { start: at, end: at + piece.length },
    });
    at += piece.length + 1;
  }
  return tokens;
}

/** A short lead-in of three commas, then many words. */
function longAfterLeadIn(size: number): Token[] {
  const pieces = ["In", "a", ",", "on", "b", ",", "at", "c", ",", "select"];
  for (let i = 0; i < size; i += 1) {
    pieces.push("item");
  }
  return tokensOf(pieces);
}

/** "a , a , a , ..." with `size` commas. */
function manyCommas(size: number): Token[] {
  const pieces: string[] = [];
  for (let i = 0; i < size; i += 1) {
    pieces.push("a", ",");
  }
  pieces.push("a");
  return tokensOf(pieces);
}

/** "If a , a , a , ..." with `size` commas: a scene-setting start. */
function ifManyCommas(size: number): Token[] {
  return tokensOf(["If", ...manyCommas(size).map((token) => token.text)]);
}

/** "If" and `size` plain words with no comma, then a comma and a verb. */
function ifLongClause(size: number): Token[] {
  const pieces = ["If"];
  for (let i = 0; i < size; i += 1) {
    pieces.push("item");
  }
  pieces.push(",", "you", "must");
  return tokensOf(pieces);
}

function prepare(
  build: (size: number) => Token[],
): (size: number) => () => unknown {
  return (size: number) => {
    const tokens = build(size);
    const tags = tagSentence(tokens);
    return () => stepStart(tokens, tags, "");
  };
}

// Alone on a Mac every size takes 0.2 to 0.6 ms, so the floor (10 ms) and the
// limits (30 and 50 ms) are at least 20 times that, for a busy machine or a
// slow CI runner.
describe("stepStart is bounded on hostile input", () => {
  it("one long sentence after a short lead-in", { timeout: 30_000 }, () => {
    expectLinearTime({
      prepare: prepare(longAfterLeadIn),
      probe: { size: 10000, limitMs: 50 },
      sizes: [1000, 4000, 16000],
      smallLimitMs: 30,
      largeLimitMs: 50,
      slack: 4,
      floorMs: 10,
    });
  });

  it("thousands of commas between single words", { timeout: 30_000 }, () => {
    expectLinearTime({
      prepare: prepare(manyCommas),
      probe: { size: 10000, limitMs: 50 },
      sizes: [1000, 4000, 16000],
      smallLimitMs: 30,
      largeLimitMs: 50,
      slack: 4,
      floorMs: 10,
    });
  });
});

/** One placeholder token that covers all of `source`, as a bold span does. */
function boldStep(source: string): () => unknown {
  const tokens: Token[] = [
    {
      text: "{UI}",
      kind: "placeholder",
      placeholder: "UI",
      maskedStart: 0,
      maskedEnd: 4,
      source: { start: 0, end: source.length },
    },
  ];
  const tags = tagSentence(tokens);
  return () => stepStart(tokens, tags, source);
}

describe("stepStart leaves out scene-setting steps in bounded time", () => {
  it(
    "a scene-setting start with thousands of commas",
    { timeout: 30_000 },
    () => {
      expectLinearTime({
        prepare: prepare(ifManyCommas),
        probe: { size: 10000, limitMs: 50 },
        sizes: [1000, 4000, 16000],
        smallLimitMs: 30,
        largeLimitMs: 50,
        slack: 4,
        floorMs: 10,
      });
    },
  );

  it(
    "a very long first clause with no comma in reach",
    { timeout: 30_000 },
    () => {
      expectLinearTime({
        prepare: prepare(ifLongClause),
        probe: { size: 10000, limitMs: 50 },
        sizes: [1000, 4000, 16000],
        smallLimitMs: 30,
        largeLimitMs: 50,
        slack: 4,
        floorMs: 10,
      });
    },
  );
});

describe("stepStart reads a hostile bold span in bounded time", () => {
  it("a bold span of many open link brackets", { timeout: 30_000 }, () => {
    expectLinearTime({
      prepare: (size: number) => boldStep("**" + "[".repeat(size) + "**"),
      probe: { size: 100_000, limitMs: 50 },
      sizes: [10_000, 40_000, 100_000],
      smallLimitMs: 30,
      largeLimitMs: 50,
      slack: 4,
      floorMs: 10,
    });
  });

  it("a bold span of unclosed bold and link runs", { timeout: 30_000 }, () => {
    expectLinearTime({
      prepare: (size: number) => boldStep("**[".repeat(size) + "x"),
      probe: { size: 40_000, limitMs: 50 },
      sizes: [4000, 16_000, 40_000],
      smallLimitMs: 30,
      largeLimitMs: 50,
      slack: 4,
      floorMs: 10,
    });
  });

  it(
    "a bold span of links with no closing parenthesis",
    { timeout: 30_000 },
    () => {
      expectLinearTime({
        prepare: (size: number) => boldStep("**" + "[a](".repeat(size) + "**"),
        probe: { size: 20_000, limitMs: 50 },
        sizes: [2000, 8000, 20_000],
        smallLimitMs: 30,
        largeLimitMs: 50,
        slack: 4,
        floorMs: 10,
      });
    },
  );
});
