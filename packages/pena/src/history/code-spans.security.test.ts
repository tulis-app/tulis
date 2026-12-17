import { expectLinearTime } from "@tulis/testkit";
import { describe, expect, it } from "vitest";
import { findCodeRanges } from "./code-spans.js";

describe("findCodeRanges timing", () => {
  it("is linear on a line of backtick runs of growing length", () => {
    expectLinearTime({
      prepare: (size) => {
        // Runs of 1, 2, 3 ... backticks, each followed by a space. No run has
        // a partner of the same length, so every opener fails to close.
        const parts: string[] = [];
        let total = 0;
        for (let n = 1; total < size; n += 1) {
          parts.push("`".repeat(n), " ");
          total += n + 1;
        }
        const text = parts.join("");
        return () => findCodeRanges(text);
      },
      probe: { size: 10_000, limitMs: 1000 },
      sizes: [50_000, 100_000, 200_000],
      smallLimitMs: 1000,
      largeLimitMs: 2000,
      slack: 4,
      floorMs: 1000,
    });
  });

  it("is linear on a line of single backticks and words", () => {
    expectLinearTime({
      prepare: (size) => {
        const text = "a `b".repeat(Math.ceil(size / 4));
        return () => findCodeRanges(text);
      },
      probe: { size: 200_000, limitMs: 1000 },
      sizes: [50_000, 100_000, 200_000],
      smallLimitMs: 1000,
      largeLimitMs: 2000,
      slack: 4,
      floorMs: 1000,
    });
  });

  it("is linear on many unclosed fences", () => {
    expectLinearTime({
      prepare: (size) => {
        // The first fence is never closed, so the rest are inside it.
        const text = "```\nx\n".repeat(Math.ceil(size / 6));
        return () => findCodeRanges(text);
      },
      probe: { size: 200_000, limitMs: 1000 },
      sizes: [50_000, 100_000, 200_000],
      smallLimitMs: 1000,
      largeLimitMs: 2000,
      slack: 4,
      floorMs: 1000,
    });
  });

  // A guard: a search for a later backtick that runs past the line end stays
  // fast on this input, so no cheap mutant fails it.
  it("is linear on invalid fence openers with a late backtick", () => {
    expectLinearTime({
      prepare: (size) => {
        const text = "```a`\n".repeat(Math.ceil(size / 6));
        return () => findCodeRanges(text);
      },
      probe: { size: 200_000, limitMs: 1000 },
      sizes: [50_000, 100_000, 200_000],
      smallLimitMs: 1000,
      largeLimitMs: 2000,
      slack: 4,
      floorMs: 1000,
    });
  });

  it("is linear on a doc made only of fence lines", () => {
    expectLinearTime({
      prepare: (size) => {
        const text = "```\n".repeat(Math.ceil(size / 4));
        return () => findCodeRanges(text);
      },
      probe: { size: 200_000, limitMs: 1000 },
      sizes: [50_000, 100_000, 200_000],
      smallLimitMs: 1000,
      largeLimitMs: 2000,
      slack: 4,
      floorMs: 1000,
    });
  });

  // A guard: a search for a backtick that runs past the line end stays fast
  // on this input, so no cheap mutant fails it.
  it("is linear on many lines with one backtick at the very end", () => {
    expectLinearTime({
      prepare: (size) => {
        const text = "plain words\n".repeat(Math.ceil(size / 12)) + "`";
        return () => findCodeRanges(text);
      },
      probe: { size: 200_000, limitMs: 1000 },
      sizes: [50_000, 100_000, 200_000],
      smallLimitMs: 1000,
      largeLimitMs: 2000,
      slack: 4,
      floorMs: 1000,
    });
  });

  it("never throws on odd text", () => {
    const bad = String.fromCodePoint(0xfffd);
    const odd = [
      "\r\n```",
      "`\u0000`",
      "> > ~~~\n~",
      `${bad}\`${bad}\``,
      "`".repeat(50),
    ];
    for (const text of odd) {
      expect(() => findCodeRanges(text)).not.toThrow();
    }
  });
});
