import { describe, expect, it } from "vitest";
import {
  compareKeptWords,
  isPlaceholderKey,
  wordEditDistance,
} from "./word-compare.js";
import { templateWords } from "./template-words.js";

const words = (text: string): string[] => text.split(" ");

describe("isPlaceholderKey", () => {
  it("accepts whole placeholders only", () => {
    expect(isPlaceholderKey("{UI}")).toBe(true);
    expect(isPlaceholderKey("{SIGN_IN}")).toBe(true);
    expect(isPlaceholderKey("{ui}")).toBe(false);
    expect(isPlaceholderKey("{UI")).toBe(false);
    expect(isPlaceholderKey("x{UI}")).toBe(false);
  });
});

describe("wordEditDistance", () => {
  it("handles the classic cases", () => {
    expect(wordEditDistance(words("a b c"), words("a b c"), 5)).toBe(0);
    expect(wordEditDistance(words("a b c"), words("a b x c"), 5)).toBe(1);
    expect(wordEditDistance(words("a b c"), words("a c"), 5)).toBe(1);
    expect(wordEditDistance(words("a b c"), words("a x c"), 5)).toBe(1);
    expect(wordEditDistance([], [], 3)).toBe(0);
    expect(wordEditDistance([], words("a b"), 3)).toBe(2);
    expect(wordEditDistance(words("a b"), [], 3)).toBe(2);
    expect(
      wordEditDistance(words("k i t t e n"), words("s i t t i n g"), 5),
    ).toBe(3);
  });

  it("is symmetric", () => {
    const a = words("one two three four five");
    const b = words("two one three five six seven");
    expect(wordEditDistance(a, b, 10)).toBe(wordEditDistance(b, a, 10));
    expect(wordEditDistance(a, b, 3)).toBe(wordEditDistance(b, a, 3));
  });

  it("returns limit + 1 when the distance is over the limit", () => {
    const a = words("a b c d");
    const b = words("w x y z");
    expect(wordEditDistance(a, b, 10)).toBe(4);
    expect(wordEditDistance(a, b, 2)).toBe(3);
    expect(wordEditDistance(a, b, 3)).toBe(4);
    expect(wordEditDistance(a, a, 0)).toBe(0);
    expect(wordEditDistance(a, words("a b c x"), 0)).toBe(1);
    expect(wordEditDistance(a, words("a b c d e"), 0)).toBe(1);
    expect(wordEditDistance(a, words("a b c d e f g"), 2)).toBe(3);
  });

  it("gives 4 for the worked example", () => {
    const sentence = templateWords(
      "{SIGN_IN} to the {PRODUCT} portal to begin",
    );
    const template = templateWords(
      "To begin, {SIGN_IN} to the {PRODUCT} portal.",
    );
    expect(wordEditDistance(sentence, template, 10)).toBe(4);
  });

  it("matches a full matrix on many small inputs inside the band", () => {
    const alphabet = ["a", "b", "c"];
    let seed = 7;
    const next = (): number => {
      seed = (seed * 1103515245 + 12345) % 2147483648;
      return seed;
    };
    const make = (): string[] => {
      const length = next() % 7;
      return Array.from({ length }, () => alphabet[next() % 3] ?? "a");
    };
    for (let round = 0; round < 300; round += 1) {
      const a = make();
      const b = make();
      const full = fullDistance(a, b);
      for (const limit of [0, 1, 2, 3, 10]) {
        expect(wordEditDistance(a, b, limit)).toBe(Math.min(full, limit + 1));
      }
    }
  });

  it("refuses a bad limit", () => {
    expect(() => wordEditDistance([], [], -1)).toThrow(RangeError);
    expect(() => wordEditDistance([], [], 1.5)).toThrow(RangeError);
    expect(() => wordEditDistance([], [], Number.NaN)).toThrow(RangeError);
  });
});

function fullDistance(a: readonly string[], b: readonly string[]): number {
  const rows: number[][] = [];
  for (let i = 0; i <= a.length; i += 1) {
    rows.push(
      Array.from({ length: b.length + 1 }, (_, j) => (i === 0 ? j : 0)),
    );
    const row = rows[i];
    if (row && i > 0) row[0] = i;
  }
  for (let i = 1; i <= a.length; i += 1) {
    for (let j = 1; j <= b.length; j += 1) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      const row = rows[i];
      const above = rows[i - 1];
      if (!row || !above) continue;
      row[j] = Math.min(
        (above[j - 1] ?? 0) + cost,
        (above[j] ?? 0) + 1,
        (row[j - 1] ?? 0) + 1,
      );
    }
  }
  return rows[a.length]?.[b.length] ?? 0;
}

describe("compareKeptWords", () => {
  it("accepts the worked example as reordered", () => {
    const sentence = templateWords(
      "{SIGN_IN} to the {PRODUCT} portal to begin",
    );
    const template = templateWords(
      "To begin, {SIGN_IN} to the {PRODUCT} portal.",
    );
    expect(compareKeptWords(sentence, template)).toEqual({
      addedWords: 0,
      reordered: true,
    });
  });

  it("accepts one added word in order", () => {
    expect(
      compareKeptWords(words("output is"), words("the output is")),
    ).toEqual({
      addedWords: 1,
      reordered: false,
    });
  });

  it("accepts an added word plus a reorder", () => {
    expect(compareKeptWords(words("b a"), words("a x b"))).toEqual({
      addedWords: 1,
      reordered: true,
    });
  });

  it("refuses a missing sentence word", () => {
    expect(compareKeptWords(words("a z"), words("a b c"))).toBeUndefined();
  });

  it("refuses a repeated word the template has only once", () => {
    expect(compareKeptWords(words("a a"), words("a b c"))).toBeUndefined();
  });

  it("refuses an extra placeholder in the template", () => {
    expect(compareKeptWords(words("a b"), words("a {UI} b"))).toBeUndefined();
  });

  it("gives 0 and false for the same keys in the same order", () => {
    expect(compareKeptWords(words("a b c"), words("a b c"))).toEqual({
      addedWords: 0,
      reordered: false,
    });
  });

  it("refuses a reorder when a placeholder kind repeats in the sentence", () => {
    expect(
      compareKeptWords(words("b {UI} a {UI}"), words("a {UI} b {UI}")),
    ).toBeUndefined();
    expect(
      compareKeptWords(words("{UI} a {UI}"), words("x {UI} a {UI}")),
    ).toEqual({ addedWords: 1, reordered: false });
  });

  it("allows a reorder with two different placeholder kinds", () => {
    expect(
      compareKeptWords(words("{UI} a {CODE}"), words("{CODE} a {UI}")),
    ).toEqual({ addedWords: 0, reordered: true });
  });

  it("refuses an empty sentence", () => {
    expect(compareKeptWords([], words("a b"))).toBeUndefined();
    expect(compareKeptWords([], [])).toBeUndefined();
  });
});
