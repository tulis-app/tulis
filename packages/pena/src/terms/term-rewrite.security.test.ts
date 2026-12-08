import { expectLinearTime } from "@tulis/testkit";
import { describe, expect, it } from "vitest";
import { rewriteTerm } from "./term-rewrite.js";
import { applyWordForm, wordFormOf } from "./word-forms.js";

describe("rewriteTerm security", () => {
  it("returns quickly for 10,000-character inputs", () => {
    const long = "a".repeat(10_000);
    const spaced = "log ".repeat(2_500);
    const start = performance.now();
    expect(rewriteTerm(long, long, long) === long).toBe(true);
    expect(rewriteTerm(spaced, "log in", spaced) === spaced).toBe(true);
    expect(rewriteTerm("Logged in", spaced, spaced)).toHaveLength(
      spaced.length,
    );
    expect(wordFormOf(spaced, long)).toBeUndefined();
    expect(applyWordForm("x " + long, "plural") === "x " + long + "s").toBe(
      true,
    );
    expect(performance.now() - start).toBeLessThan(500);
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
      smallLimitMs: 400,
      largeLimitMs: 1000,
      slack: 3,
      floorMs: 50,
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
