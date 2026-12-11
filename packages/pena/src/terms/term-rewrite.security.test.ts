import { expectFasterThan, expectLinearTime } from "@tulis/testkit";
import { describe, expect, it } from "vitest";
import { rewriteTerm } from "./term-rewrite.js";
import { applyWordForm, wordFormOf } from "./word-forms.js";

describe("rewriteTerm security", () => {
  // Alone on a Mac the five calls take about 4 ms; the 500 ms limit is more
  // than 20 times that, for a busy machine or a slow CI runner.
  it("returns quickly for 10,000-character inputs", () => {
    const long = "a".repeat(10_000);
    const spaced = "log ".repeat(2_500);
    let results: readonly unknown[] = [];
    expectFasterThan(
      () => {
        results = [
          rewriteTerm(long, long, long),
          rewriteTerm(spaced, "log in", spaced),
          rewriteTerm("Logged in", spaced, spaced),
          wordFormOf(spaced, long),
          applyWordForm("x " + long, "plural"),
        ];
      },
      500,
      { label: "rewriteTerm on 10,000-character inputs" },
    );
    expect(results[0] === long).toBe(true);
    expect(results[1] === spaced).toBe(true);
    expect(results[2]).toHaveLength(spaced.length);
    expect(results[3]).toBeUndefined();
    expect(results[4] === "x " + long + "s").toBe(true);
  });

  it("grows linearly with whitespace runs and many words", () => {
    expectLinearTime({
      prepare: (size) => {
        const words = "word ".repeat(size);
        const gaps = "a" + " \t".repeat(size) + "b";
        return () => {
          rewriteTerm(gaps, words, words);
          wordFormOf(words, gaps);
          applyWordForm(words, "plural");
          applyWordForm(gaps, "past");
        };
      },
      probe: { size: 5_000, limitMs: 400 },
      sizes: [5_000, 10_000, 20_000],
      // Alone on a Mac: 3.6, 6.7 and 15 ms at 5,000, 10,000 and 20,000. The
      // floor and the large limit (320 ms) are more than 20 times the largest,
      // for a busy machine or a slow CI runner.
      smallLimitMs: 400,
      largeLimitMs: 320,
      slack: 3,
      floorMs: 320,
    });
  });

  it("treats regex characters as plain text", () => {
    expect(rewriteTerm("(a+)+$", "(a+)+$", "x.*")).toBe("x.*");
    expect(wordFormOf("a.b", "axb")).toBeUndefined();
  });

  it("handles empty input", () => {
    expect(rewriteTerm("", "", "")).toBe("");
  });
});
