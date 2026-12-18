import { describe, expect, it } from "vitest";
import type { VariantGroup } from "../config/variants-types.js";
import { findSwaps } from "./find-swaps.js";
import type {
  CandidatePair,
  GroupSwaps,
  HistoryCommitEdits,
  SwapDirection,
  SwapPlace,
  SwapResult,
  WordChange,
} from "./history-model.js";
import { mergeSwapResults, mergeSwapResultsWithLimit } from "./merge-swaps.js";

const EMPTY: SwapResult = {
  groups: [],
  candidates: [],
  pairsOverLimit: 0,
  inCode: 0,
  inMarkup: 0,
};

function dir(
  from: string,
  to: string,
  swaps: number,
  commits = 1,
  newestTime = 100,
): SwapDirection {
  return { from, to, swaps, commits, newestTime };
}

function place(commit: string, line = 1): SwapPlace {
  return { commit, path: "a.md", line };
}

function group(
  groupId: string,
  directions: SwapDirection[],
  commits = 1,
  examples: SwapPlace[] = [],
): GroupSwaps {
  return { groupId, directions, commits, examples };
}

function pair(
  a: string,
  b: string,
  swaps: number,
  commits = 1,
  examples: SwapPlace[] = [],
): CandidatePair {
  return {
    words: [a, b],
    directions: [dir(a, b, swaps, commits)],
    commits,
    examples,
  };
}

function result(parts: Partial<SwapResult>): SwapResult {
  return { ...EMPTY, ...parts };
}

function deepFreeze<T>(value: T): T {
  if (typeof value === "object" && value !== null) {
    Object.freeze(value);
    for (const inner of Object.values(value)) {
      deepFreeze(inner);
    }
  }
  return value;
}

describe("mergeSwapResults", () => {
  it("returns an equal result when either side is empty", () => {
    const full = result({
      groups: [group("g", [dir("a", "b", 2)], 1, [place("c1")])],
      candidates: [pair("x", "y", 3, 2, [place("c1")])],
      pairsOverLimit: 4,
      inCode: 5,
    });
    expect(mergeSwapResults(EMPTY, full, ["g"])).toEqual(full);
    expect(mergeSwapResults(full, EMPTY, ["g"])).toEqual(full);
    expect(mergeSwapResults(EMPTY, EMPTY, ["g"])).toEqual(EMPTY);
  });

  it("adds swaps and commits of the same group and keeps the larger time", () => {
    const older = result({
      groups: [group("g", [dir("a", "b", 2, 1, 300)], 1)],
    });
    const newer = result({
      groups: [group("g", [dir("a", "b", 3, 2, 200)], 2)],
    });
    expect(mergeSwapResults(older, newer, ["g"]).groups).toEqual([
      group("g", [dir("a", "b", 5, 3, 300)], 3),
    ]);
    const newerTime = result({
      groups: [group("g", [dir("a", "b", 1, 1, 900)], 1)],
    });
    expect(
      mergeSwapResults(older, newerTime, ["g"]).groups[0]?.directions[0]
        ?.newestTime,
    ).toBe(900);
  });

  it("puts newer examples first and keeps three", () => {
    const older = result({
      groups: [group("g", [dir("a", "b", 1)], 1, [place("o1"), place("o2")])],
    });
    const newer = result({
      groups: [group("g", [dir("a", "b", 1)], 1, [place("n1"), place("n2")])],
    });
    const merged = mergeSwapResults(older, newer, ["g"]);
    expect(merged.groups[0]?.examples.map((e) => e.commit)).toEqual([
      "n1",
      "n2",
      "o1",
    ]);
  });

  it("keeps a direction found on one side only", () => {
    const older = result({
      groups: [group("g", [dir("a", "b", 2), dir("b", "a", 1)], 1)],
    });
    const newer = result({
      groups: [group("g", [dir("a", "b", 1), dir("c", "d", 1)], 1)],
    });
    expect(mergeSwapResults(older, newer, ["g"]).groups[0]?.directions).toEqual(
      [dir("a", "b", 3, 2), dir("b", "a", 1), dir("c", "d", 1)],
    );
  });

  it("sorts directions again after adding", () => {
    const older = result({
      groups: [group("g", [dir("a", "b", 3), dir("b", "a", 2)], 1)],
    });
    const newer = result({
      groups: [group("g", [dir("b", "a", 5)], 1)],
    });
    const directions = mergeSwapResults(older, newer, ["g"]).groups[0]
      ?.directions;
    expect(directions?.map((d) => d.from)).toEqual(["b", "a"]);
    expect(directions?.[0]?.swaps).toBe(7);
  });

  it("orders ties by from then to", () => {
    const older = result({
      groups: [group("g", [dir("b", "z", 1), dir("a", "z", 1)], 1)],
    });
    const newer = result({ groups: [group("g", [dir("a", "y", 1)], 1)] });
    const directions = mergeSwapResults(older, newer, ["g"]).groups[0]
      ?.directions;
    expect(directions?.map((d) => d.from + d.to)).toEqual(["ay", "az", "bz"]);
  });

  it("orders groups by groupIds and drops unknown ones", () => {
    const older = result({
      groups: [group("b", [dir("x", "y", 1)]), group("gone", [])],
    });
    const newer = result({ groups: [group("a", [dir("x", "y", 1)])] });
    const merged = mergeSwapResults(older, newer, ["a", "c", "b"]);
    expect(merged.groups.map((g) => g.groupId)).toEqual(["a", "b"]);
  });

  it("matches candidates by words and sorts by commits, swaps, words", () => {
    const older = result({
      candidates: [
        pair("c", "d", 5, 1),
        pair("a", "b", 1, 1),
        pair("e", "f", 2, 3),
      ],
    });
    const newer = result({
      candidates: [pair("a", "b", 1, 1), pair("g", "h", 5, 1)],
    });
    const merged = mergeSwapResults(older, newer, []);
    expect(merged.candidates.map((c) => c.words.join("+"))).toEqual([
      "e+f",
      "a+b",
      "c+d",
      "g+h",
    ]);
    expect(merged.candidates[1]).toEqual(pair("a", "b", 2, 2));
  });

  it("breaks candidate ties by the second word", () => {
    const older = result({
      candidates: [pair("a", "z", 1), pair("a", "c", 1)],
    });
    const merged = mergeSwapResults(older, EMPTY, []);
    expect(merged.candidates.map((c) => c.words[1])).toEqual(["c", "z"]);
  });

  it("lists a group once when groupIds repeats it", () => {
    const older = result({ groups: [group("g", [dir("a", "b", 1)])] });
    const merged = mergeSwapResults(older, EMPTY, ["g", "g"]);
    expect(merged.groups).toHaveLength(1);
  });

  it("cuts the lowest pairs at the limit and counts their swaps", () => {
    const older = result({
      candidates: [pair("a", "b", 1, 3), pair("c", "d", 4, 1)],
      pairsOverLimit: 10,
    });
    const newer = result({
      candidates: [pair("e", "f", 6, 1)],
      pairsOverLimit: 20,
    });
    const merged = mergeSwapResultsWithLimit(older, newer, [], 2);
    expect(merged.candidates.map((c) => c.words.join("+"))).toEqual([
      "a+b",
      "e+f",
    ]);
    expect(merged.pairsOverLimit).toBe(10 + 20 + 4);
  });

  it("adds inCode and pairsOverLimit", () => {
    const merged = mergeSwapResults(
      result({ inCode: 2, pairsOverLimit: 3 }),
      result({ inCode: 5, pairsOverLimit: 7 }),
      [],
    );
    expect(merged.inCode).toBe(7);
    expect(merged.pairsOverLimit).toBe(10);
  });

  it("adds inMarkup", () => {
    const merged = mergeSwapResults(
      result({ inMarkup: 2, inCode: 1 }),
      result({ inMarkup: 5, inCode: 4 }),
      [],
    );
    expect(merged.inMarkup).toBe(7);
    expect(merged.inCode).toBe(5);
  });

  it("does not change its inputs", () => {
    const older = deepFreeze(
      result({
        groups: [group("g", [dir("a", "b", 1)], 1, [place("o")])],
        candidates: [pair("x", "y", 1, 1, [place("o")])],
      }),
    );
    const newer = deepFreeze(
      result({
        groups: [group("g", [dir("a", "b", 1)], 1, [place("n")])],
        candidates: [pair("x", "y", 1, 1, [place("n")]), pair("p", "q", 1)],
      }),
    );
    const copyOlder = structuredClone(older);
    const copyNewer = structuredClone(newer);
    const merged = mergeSwapResults(older, newer, ["g"]);
    expect(older).toEqual(copyOlder);
    expect(newer).toEqual(copyNewer);
    expect(merged.groups[0]).not.toBe(older.groups[0]);
    expect(merged.candidates).toHaveLength(2);
  });

  it("merges a pair with words __proto__ and constructor like any other", () => {
    const older = result({
      candidates: [pair("__proto__", "constructor", 1, 1)],
      groups: [group("__proto__", [dir("a", "b", 1)])],
    });
    const newer = result({
      candidates: [pair("__proto__", "constructor", 2, 1)],
      groups: [group("__proto__", [dir("a", "b", 2)])],
    });
    const merged = mergeSwapResults(older, newer, ["__proto__"]);
    expect(merged.candidates).toEqual([pair("__proto__", "constructor", 3, 2)]);
    expect(merged.groups[0]?.directions[0]?.swaps).toBe(3);
  });
});

function change(before: string, after: string, line = 1): WordChange {
  return {
    before,
    after,
    line,
    inCode: false,
    inMarkup: false,
    nextToPrevious: false,
  };
}

function commitOf(
  id: string,
  time: number,
  changes: readonly WordChange[],
): HistoryCommitEdits {
  return {
    commit: {
      id,
      time,
      filesChanged: 1,
      docChanges: [],
      docsOverLimit: false,
    },
    edits: [{ path: "a.md", changes, dropped: 0 }],
    skipped: [],
  };
}

describe("mergeSwapResults against findSwaps", () => {
  it("equals findSwaps over both passes together", () => {
    const groups: VariantGroup[] = [
      {
        id: "login",
        kind: "verb-noun",
        noun: "login",
        verb: "log in",
        source: "seed",
      },
      {
        id: "click-select",
        kind: "synonym",
        variants: ["click", "select"],
        source: "team",
      },
    ];
    const commitsA = [
      commitOf("a2", 200, [
        change("click", "select", 2),
        change("utilize", "use", 3),
        change("code sample", "example", 4),
      ]),
      commitOf("a1", 100, [
        change("login", "log in"),
        change("click", "select"),
      ]),
    ];
    const commitsB = [
      commitOf("b2", 400, [
        change("select", "click"),
        change("use", "utilize"),
      ]),
      commitOf("b1", 300, [
        change("log in", "login", 5),
        change("utilize", "use", 6),
        { ...change("alpha", "beta"), inCode: true },
      ]),
    ];
    const merged = mergeSwapResults(
      findSwaps(commitsA, groups),
      findSwaps(commitsB, groups),
      groups.map((g) => g.id),
    );
    expect(merged).toEqual(findSwaps([...commitsB, ...commitsA], groups));
    expect(merged.candidates.length).toBeGreaterThan(0);
    expect(merged.inCode).toBe(1);
  });
});
