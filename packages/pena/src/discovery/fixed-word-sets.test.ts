import { describe, expect, it } from "vitest";
import { FIXED_WORD_SETS } from "./fixed-word-sets.js";
import { findPendingGroups } from "./pending-groups.js";

function kept(a: string, b: string): number {
  return findPendingGroups({
    templates: { pairs: [], pairsOverLimit: 0, slotOverflow: 0 },
    candidates: [
      {
        words: a < b ? [a, b] : [b, a],
        directions: [{ from: a, to: b, swaps: 5, commits: 5, newestTime: 1 }],
        commits: 5,
        examples: [],
      },
    ],
    groups: [],
    rejected: [],
  }).groups.length;
}

describe("FIXED_WORD_SETS", () => {
  it("holds lower-case words, each once in its set, in sets of two or more", () => {
    for (const set of FIXED_WORD_SETS) {
      expect(set.length).toBeGreaterThanOrEqual(2);
      expect(new Set(set).size).toBe(set.length);
      for (const word of set) {
        expect(word).toBe(word.toLowerCase());
      }
    }
  });

  it("leaves out every pair of words in one set", () => {
    for (const set of FIXED_WORD_SETS) {
      for (const a of set) {
        for (const b of set) {
          if (a < b) {
            expect(kept(a, b), `${a} / ${b}`).toBe(0);
          }
        }
      }
    }
  });

  it("names the sets the writers' rules list", () => {
    const flat = FIXED_WORD_SETS.map((set) => set.join(" "));
    for (const needle of [
      "true false",
      "yes no",
      "on off",
      "enabled disabled",
      "enable disable",
      "open close",
      "min max",
      "older newer",
    ]) {
      expect(flat).toContain(needle);
    }
    expect(FIXED_WORD_SETS.some((set) => set.includes("tenth"))).toBe(true);
    expect(FIXED_WORD_SETS.some((set) => set.includes("twenty"))).toBe(true);
    expect(FIXED_WORD_SETS.some((set) => set.includes("experimental"))).toBe(
      true,
    );
  });

  it("does not hide a pair across two sets", () => {
    expect(kept("monday", "january")).toBe(1);
    expect(kept("open", "delete")).toBe(1);
  });
});
