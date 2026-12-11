import { expectFasterThan, expectLinearTime } from "@tulis/testkit";
import { describe, expect, it } from "vitest";
import type { RepoSpellings, SpellingTally } from "./discovery-types.js";
import { findCandidates } from "./find-candidates.js";

function tally(uses: number, docs: number): SpellingTally {
  return { uses, docs, examples: [] };
}

function repoOf(
  name: string,
  spellings: Map<string, SpellingTally>,
): RepoSpellings {
  return { repo: name, docsCounted: 1, spellings, truncated: false };
}

/** Letters only, so the pieces are never function words or inflectable oddities. */
function code(index: number): string {
  let rest = index;
  let text = "";
  do {
    text += String.fromCharCode(97 + (rest % 26));
    rest = Math.floor(rest / 26);
  } while (rest > 0);
  return "qz" + text;
}

describe("size", () => {
  it("drops 200,000 one-use spellings before any grouping", () => {
    const first = new Map<string, SpellingTally>();
    const second = new Map<string, SpellingTally>();
    for (let index = 0; index < 100_000; index += 1) {
      first.set(code(index) + " x", tally(1, 1));
      second.set(code(index) + "x", tally(1, 1));
    }
    const repos = [repoOf("a", first), repoOf("b", second)];
    expect(findCandidates(repos)).toEqual([]);
    // Alone on a quiet Mac: about 25 ms warm, 55 ms on the first call. The
    // limit is more than 35 times the slower one.
    expectFasterThan(() => findCandidates(repos), 2000, {
      label: "200,000 one-use spellings",
    });
  });
});

describe("timing", () => {
  it("grows linearly with the kept spellings", () => {
    expectLinearTime({
      prepare: (size) => {
        const spellings = new Map<string, SpellingTally>();
        for (let index = 0; index < size; index += 1) {
          spellings.set(code(index) + " k", tally(5, 3));
          spellings.set(code(index) + "k", tally(5, 3));
          spellings.set(code(index) + "ks", tally(4, 3));
        }
        const repos = [repoOf("a", spellings), repoOf("b", spellings)];
        return () => findCandidates(repos);
      },
      probe: { size: 500, limitMs: 200 },
      sizes: [1000, 2000, 8000],
      smallLimitMs: 200,
      largeLimitMs: 1200,
      slack: 4,
      // Alone on a quiet Mac: about 50 ms at 8000. The floor is 24 times that.
      floorMs: 1200,
    });
  });
});

describe("odd characters", () => {
  const bidi = String.fromCodePoint(0x202e);
  const zeroWidth = String.fromCodePoint(0x200b);
  const joiner = String.fromCodePoint(0x200d);
  const nul = String.fromCodePoint(0);
  const softHyphen = String.fromCodePoint(0xad);
  const lone = String.fromCodePoint(0xd800);

  it("does not throw on odd spellings", () => {
    const spellings = new Map<string, SpellingTally>();
    for (const odd of [bidi, zeroWidth, joiner, nul, softHyphen, lone]) {
      spellings.set("set" + odd + "up", tally(5, 3));
      spellings.set("set " + odd + "up", tally(5, 3));
      spellings.set("set" + odd + " up", tally(5, 3));
      spellings.set(odd + odd + odd + odd, tally(5, 3));
      spellings.set(odd + " " + odd, tally(5, 3));
    }
    spellings.set("setup", tally(5, 3));
    spellings.set("set up", tally(5, 3));
    expect(() => findCandidates([repoOf("a", spellings)])).not.toThrow();
  });

  it("does not group a spelling that hides a zero-width character", () => {
    const spellings = new Map<string, SpellingTally>();
    spellings.set("setup", tally(5, 3));
    spellings.set("set" + zeroWidth + " up", tally(5, 3));
    const groups = findCandidates([repoOf("a", spellings)]);
    // No suggestion is built on hidden text, so the pair gives no group at all.
    expect(groups).toEqual([]);
  });

  it("keeps spellings out of error messages", () => {
    const spellings = new Map<string, SpellingTally>();
    spellings.set(bidi + "secret", tally(5, 3));
    const repos = [repoOf("a", spellings), repoOf("a", spellings)];
    // An Error instance makes toThrow compare the whole message, so any
    // spelling added to it fails.
    expect(() => findCandidates(repos)).toThrow(
      new Error("Each repo needs a different name."),
    );
    expect(() => findCandidates(repos, { minUses: 0 })).toThrow(
      new RangeError("minUses must be a whole number of at least 1."),
    );
  });
});
