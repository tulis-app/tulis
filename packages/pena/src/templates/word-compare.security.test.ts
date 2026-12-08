import { describe, expect, it } from "vitest";
import { compareKeptWords, wordEditDistance } from "./word-compare.js";

function manyWords(count: number, prefix: string): string[] {
  return Array.from({ length: count }, (_, i) => `${prefix}${String(i)}`);
}

function timeIt(run: () => void): number {
  const start = performance.now();
  run();
  return performance.now() - start;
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
  it("stays in the band for two long unrelated lists", () => {
    const a = manyWords(5000, "a");
    const b = manyWords(5000, "b");
    wordEditDistance(a.slice(0, 50), b.slice(0, 50), 10);
    const elapsed = timeIt(() => {
      expect(wordEditDistance(a, b, 10)).toBe(11);
    });
    // Early stop ends after the first row; a full matrix is 25 million cells.
    expect(elapsed).toBeLessThan(25);
  });

  it("fills only the band for long lists that stay close", () => {
    const a = manyWords(5000, "w");
    const b = [...a];
    b[2500] = "changed";
    b.splice(1200, 1);
    const elapsed = timeIt(() => {
      expect(wordEditDistance(a, b, 10)).toBe(2);
    });
    // Band: 5,000 rows x 21 cells. A full matrix (25 million cells) is far slower.
    expect(elapsed).toBeLessThan(60);
  });

  it("grows about linearly with list length", () => {
    const run = (size: number): number => {
      const a = manyWords(size, "w");
      const b = [...a];
      b[size >> 1] = "changed";
      let best = Infinity;
      for (let i = 0; i < 3; i += 1) {
        best = Math.min(
          best,
          timeIt(() => wordEditDistance(a, b, 10)),
        );
      }
      return best;
    };
    run(500);
    const small = run(1000);
    const large = run(4000);
    // 4x the words should be about 4x the time; a full matrix would be 16x.
    expect(large).toBeLessThan(Math.max(small, 0.2) * 10);
  });

  it("checks kept words in linear time", () => {
    const run = (size: number): number => {
      const sentence = manyWords(size, "w");
      const template = [
        ...manyWords(size, "w"),
        ...manyWords(size, "x"),
      ].reverse();
      let best = Infinity;
      for (let i = 0; i < 3; i += 1) {
        best = Math.min(
          best,
          timeIt(() => compareKeptWords(sentence, template)),
        );
      }
      return best;
    };
    run(1000);
    const small = run(5000);
    const large = run(20000);
    // A nested-loop containment check would be 16x slower here.
    // The floor keeps a sub-millisecond small time from setting a limit that CI noise breaks (macOS CI, 2-10);
    // a per-word scan of the sentence takes over a second at the large size and fails both checks.
    expect(large).toBeLessThan(Math.max(small, 5) * 8);
    expect(large).toBeLessThan(300);
  });
});
