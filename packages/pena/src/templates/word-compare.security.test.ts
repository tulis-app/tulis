import { expectFasterThan, expectLinearTime } from "@tulis/testkit";
import { describe, expect, it } from "vitest";
import { compareKeptWords, wordEditDistance } from "./word-compare.js";

function manyWords(count: number, prefix: string): string[] {
  return Array.from({ length: count }, (_, i) => `${prefix}${String(i)}`);
}

describe("word comparison with odd keys", () => {
  it("handles __proto__ and constructor keys in both functions", () => {
    const a = ["__proto__", "constructor", "x"];
    const b = ["constructor", "__proto__", "x"];
    expect(wordEditDistance(a, b, 5)).toBe(2);
    expect(wordEditDistance(a, a, 0)).toBe(0);
    expect(compareKeptWords(a, b)).toEqual({ addedWords: 0, reordered: true });
    expect(
      compareKeptWords(["__proto__"], ["constructor", "x"]),
    ).toBeUndefined();
    expect(
      compareKeptWords(["__proto__", "__proto__"], ["__proto__", "y"]),
    ).toBeUndefined();
    expect(
      compareKeptWords(["constructor"], ["toString", "constructor"]),
    ).toEqual({ addedWords: 1, reordered: false });
  });
});

describe("word comparison timing", () => {
  // Limits are at least 20 times the time on a quiet Mac (0.3 to 7 ms), so a
  // loaded or slow runner passes; the mutants named below take far longer.
  it("stays in the band for two long unrelated lists", () => {
    const a = manyWords(5000, "a");
    const b = manyWords(5000, "b");
    wordEditDistance(a.slice(0, 50), b.slice(0, 50), 10);
    expect(wordEditDistance(a, b, 10)).toBe(11);
    // Early stop ends after the first row; a full matrix is 25 million cells.
    expectFasterThan(() => wordEditDistance(a, b, 10), 8, {
      label: "unrelated lists",
      runs: 3,
    });
  });

  it("fills only the band for long lists that stay close", () => {
    const a = manyWords(5000, "w");
    const b = [...a];
    b[2500] = "changed";
    b.splice(1200, 1);
    expect(wordEditDistance(a, b, 10)).toBe(2);
    // Band: 5,000 rows x 21 cells. A full matrix (25 million cells) is far slower.
    expectFasterThan(() => wordEditDistance(a, b, 10), 40, {
      label: "close lists",
      runs: 3,
    });
  });

  it("grows about linearly with list length", () => {
    expectLinearTime({
      prepare: (size) => {
        const a = manyWords(size, "w");
        const b = [...a];
        b[size >> 1] = "changed";
        return () => wordEditDistance(a, b, 10);
      },
      probe: { size: 1000, limitMs: 15 },
      sizes: [2000, 8000],
      smallLimitMs: 15,
      largeLimitMs: 40,
      // 4x the words should be about 4x the time; a full matrix would be 16x.
      slack: 2.5,
      floorMs: 40,
    });
  });

  it("checks kept words in linear time", () => {
    expectLinearTime({
      prepare: (size) => {
        const sentence = manyWords(size, "w");
        const template = [
          ...manyWords(size, "w"),
          ...manyWords(size, "x"),
        ].reverse();
        return () => compareKeptWords(sentence, template);
      },
      probe: { size: 1000, limitMs: 40 },
      sizes: [5000, 20000],
      smallLimitMs: 80,
      largeLimitMs: 160,
      // A nested-loop containment check would be 16x slower here.
      // The floor keeps a small time from setting a limit that CI noise breaks (seen on macOS CI);
      // a per-word scan of the sentence takes about 900 ms at the large size and fails both checks.
      slack: 2,
      floorMs: 160,
    });
  });
});
