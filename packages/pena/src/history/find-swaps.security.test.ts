import { expectLinearTime } from "@tulis/testkit";
import { describe, expect, it } from "vitest";
import type { VariantGroup } from "../config/variants-types.js";
import { findSwaps } from "./find-swaps.js";
import type {
  HistoryCommitEdits,
  HistoryDocEdit,
  WordChange,
} from "./history-model.js";

function change(
  before: string,
  after: string,
  extra: Partial<WordChange> = {},
): WordChange {
  return {
    before,
    after,
    line: 1,
    inCode: false,
    inMarkup: false,
    nextToPrevious: false,
    ...extra,
  };
}

function commitOf(
  id: string,
  edits: readonly HistoryDocEdit[],
): HistoryCommitEdits {
  return {
    commit: {
      id,
      time: 1,
      filesChanged: edits.length,
      docChanges: [],
      docsOverLimit: false,
    },
    edits,
    skipped: [],
  };
}

function oneDoc(changes: readonly WordChange[]): HistoryCommitEdits[] {
  return [commitOf("c1", [{ path: "a.md", changes, dropped: 0 }])];
}

/** A lower case word of letters only, made from a number. */
function word(n: number, length = 6): string {
  let rest = n;
  let text = "";
  do {
    text += String.fromCharCode(97 + (rest % 26));
    rest = Math.floor(rest / 26);
  } while (rest > 0);
  return text.padEnd(length, "q");
}

describe("findSwaps timing", () => {
  // The sizes are 8 times apart so the growth check can fail. A scan of the
  // kept pairs per swap runs only about 1.3 times over the growth limit, so
  // this is a guard against quadratic cost, not a precise proof.
  it("grows linearly with the number of distinct swaps", () => {
    expectLinearTime({
      prepare: (size) => {
        const changes = Array.from({ length: size }, (_, i) =>
          change(word(i), word(i + size)),
        );
        const commits = oneDoc(changes);
        return () => findSwaps(commits, []);
      },
      probe: { size: 4000, limitMs: 500 },
      sizes: [2500, 5000, 20_000],
      smallLimitMs: 800,
      largeLimitMs: 3000,
      slack: 4,
      floorMs: 300,
    });
  });

  it("grows linearly with the number of commits", () => {
    expectLinearTime({
      prepare: (size) => {
        const commits = Array.from({ length: size }, (_, i) =>
          commitOf("c" + String(i), [
            {
              path: "a.md",
              changes: [change("login", "log in"), change("click", "press")],
              dropped: 0,
            },
          ]),
        );
        const groups: VariantGroup[] = [
          {
            id: "login",
            kind: "verb-noun",
            noun: "login",
            verb: "log in",
            source: "seed",
          },
        ];
        return () => findSwaps(commits, groups);
      },
      probe: { size: 4000, limitMs: 1000 },
      sizes: [5000, 10_000, 20_000],
      smallLimitMs: 2000,
      largeLimitMs: 3000,
      slack: 4,
      floorMs: 1000,
    });
  });

  it("grows linearly with long words of 100 characters", () => {
    expectLinearTime({
      prepare: (size) => {
        const changes = Array.from({ length: size }, (_, i) =>
          change(word(i, 100), word(i + size, 100)),
        );
        const commits = oneDoc(changes);
        return () => findSwaps(commits, []);
      },
      probe: { size: 1500, limitMs: 1000 },
      sizes: [2000, 4000, 8000],
      smallLimitMs: 2000,
      largeLimitMs: 3000,
      slack: 4,
      floorMs: 1000,
    });
  });

  it("grows linearly with the number of groups", () => {
    expectLinearTime({
      prepare: (size) => {
        const groups: VariantGroup[] = Array.from({ length: size }, (_, i) => ({
          id: "g" + String(i),
          kind: "synonym",
          variants: [word(i), word(i + size)],
          source: "team",
        }));
        const commits = oneDoc([
          change(word(1), word(1 + size)),
          change("alpha", "beta"),
        ]);
        return () => findSwaps(commits, groups);
      },
      probe: { size: 2000, limitMs: 1000 },
      sizes: [3000, 6000, 12_000],
      smallLimitMs: 2000,
      largeLimitMs: 3000,
      slack: 4,
      floorMs: 1000,
    });
  });

  it("grows linearly when every change is a split piece", () => {
    expectLinearTime({
      prepare: (size) => {
        const changes: WordChange[] = [];
        for (let i = 0; i < size; i += 1) {
          changes.push(change("log", "login"));
          changes.push(change("in", "", { nextToPrevious: true }));
        }
        const commits = oneDoc(changes);
        return () => findSwaps(commits, []);
      },
      probe: { size: 4000, limitMs: 1000 },
      sizes: [5000, 10_000, 20_000],
      smallLimitMs: 2000,
      largeLimitMs: 3000,
      slack: 4,
      floorMs: 1000,
    });
  });
});

describe("findSwaps odd input", () => {
  it("never throws on combining marks, right to left letters and U+FFFD", () => {
    const replacement = String.fromCodePoint(0xfffd);
    const combining = "e" + String.fromCodePoint(0x301);
    const nul = String.fromCodePoint(0);
    const hebrew = String.fromCodePoint(0x5e9, 0x5dc, 0x5d5, 0x5dd);
    const arabic = String.fromCodePoint(0x645, 0x631, 0x62d, 0x628, 0x627);
    const dotted = String.fromCodePoint(0x130) + "stanbul";
    const lone = String.fromCharCode(0xd800);
    const samples = [
      combining,
      hebrew,
      arabic,
      replacement,
      "a" + replacement + "b",
      nul,
      lone,
      dotted,
      "",
      " ",
      "-",
      "'",
    ];
    const changes: WordChange[] = [];
    for (const a of samples) {
      for (const b of samples) {
        changes.push(change(a, b), change(a, b, { nextToPrevious: true }));
      }
    }
    const group: VariantGroup = {
      id: "odd",
      kind: "synonym",
      variants: samples,
      source: "team",
    };
    expect(() => findSwaps(oneDoc(changes), [group])).not.toThrow();
    const result = findSwaps(oneDoc(changes), []);
    expect(result.candidates.length).toBeGreaterThan(0);
  });

  it("treats a decomposed and a composed letter as the same wording", () => {
    const decomposed = "cafe" + String.fromCodePoint(0x301);
    const composed = "caf" + String.fromCodePoint(0xe9);
    const result = findSwaps(oneDoc([change(decomposed, composed)]), []);
    expect(result.candidates).toEqual([]);
  });

  it("does not use a locale for lower case", () => {
    const result = findSwaps(
      oneDoc([change("TITLE", "title"), change("I", "i")]),
      [],
    );
    expect(result.candidates).toEqual([]);
  });

  it("handles groups with empty and odd variants", () => {
    const groups: VariantGroup[] = [
      { id: "a", kind: "synonym", variants: [], source: "team" },
      { id: "b", kind: "synonym", variants: ["", " "], source: "team" },
      {
        id: "c",
        kind: "verb-noun",
        noun: "",
        verb: "",
        source: "team",
      },
    ];
    const result = findSwaps(oneDoc([change("alpha", "beta")]), groups);
    expect(result.groups).toEqual([]);
    expect(result.candidates).toHaveLength(1);
  });

  it("keeps memory bounded: examples stay at three over many swaps", () => {
    const changes = Array.from({ length: 5000 }, (_, i) =>
      change("alpha", "beta", { line: i + 1 }),
    );
    const pair = findSwaps(oneDoc(changes), []).candidates[0];
    expect(pair?.examples).toHaveLength(3);
    expect(pair?.directions[0]?.swaps).toBe(5000);
  });
});
