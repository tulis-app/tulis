import { describe, expect, it } from "vitest";
import type { VariantGroup } from "../config/variants-types.js";
import { findSwaps, findSwapsWithLimit } from "./find-swaps.js";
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

function edit(path: string, changes: readonly WordChange[]): HistoryDocEdit {
  return { path, changes, dropped: 0 };
}

function commitOf(
  id: string,
  time: number,
  edits: readonly HistoryDocEdit[],
): HistoryCommitEdits {
  return {
    commit: {
      id,
      time,
      filesChanged: edits.length,
      docChanges: [],
      docsOverLimit: false,
    },
    edits,
    skipped: [],
  };
}

/** One commit with one doc holding the given changes. */
function one(
  changes: readonly WordChange[],
  id = "c1",
  time = 100,
): HistoryCommitEdits[] {
  return [commitOf(id, time, [edit("a.md", changes)])];
}

const LOGIN: VariantGroup = {
  id: "login",
  kind: "verb-noun",
  noun: "login",
  verb: "log in",
  source: "seed",
};

const CLICK: VariantGroup = {
  id: "click-select",
  kind: "synonym",
  variants: ["click", "select"],
  source: "team",
};

describe("findSwaps known groups", () => {
  it("counts login to log in and back in both directions", () => {
    const commits = [
      commitOf("c3", 300, [edit("a.md", [change("login", "log in")])]),
      commitOf("c2", 200, [
        edit("a.md", [change("log in", "login", { line: 4 })]),
        edit("b.md", [change("log in", "login", { line: 9 })]),
      ]),
      commitOf("c1", 100, [edit("a.md", [change("login", "log in")])]),
    ];
    const result = findSwaps(commits, [LOGIN]);
    expect(result.groups).toHaveLength(1);
    const group = result.groups[0];
    expect(group?.groupId).toBe("login");
    expect(group?.commits).toBe(3);
    expect(group?.directions).toEqual([
      { from: "log in", to: "login", swaps: 2, commits: 1, newestTime: 200 },
      { from: "login", to: "log in", swaps: 2, commits: 2, newestTime: 300 },
    ]);
    expect(result.candidates).toEqual([]);
  });

  it("reports an inflected form under the written variant", () => {
    const result = findSwaps(one([change("logged in", "login")]), [LOGIN]);
    expect(result.groups[0]?.directions).toEqual([
      { from: "log in", to: "login", swaps: 1, commits: 1, newestTime: 100 },
    ]);
  });

  it("matches a synonym group after trimming small words", () => {
    const result = findSwaps(one([change("Click the", "Select")]), [CLICK]);
    expect(result.groups[0]?.directions).toEqual([
      { from: "click", to: "select", swaps: 1, commits: 1, newestTime: 100 },
    ]);
    expect(result.candidates).toEqual([]);
  });

  it("writes the swap in the group's own spelling for upper case text", () => {
    const group: VariantGroup = {
      id: "g",
      kind: "synonym",
      variants: ["E-mail", "Email"],
      source: "team",
    };
    const result = findSwaps(one([change("email", "e-mail")]), [group]);
    expect(result.groups[0]?.directions[0]?.from).toBe("Email");
    expect(result.groups[0]?.directions[0]?.to).toBe("E-mail");
  });

  it("never trims a side down to nothing", () => {
    const group: VariantGroup = {
      id: "g",
      kind: "synonym",
      variants: ["the", "that"],
      source: "team",
    };
    const result = findSwaps(one([change("the", "that")]), [group]);
    expect(result.groups).toHaveLength(1);
  });

  it("counts a swap for every group that matches", () => {
    const other: VariantGroup = {
      id: "second",
      kind: "synonym",
      variants: ["login", "sign in"],
      source: "team",
    };
    const result = findSwaps(one([change("login", "log in")]), [LOGIN, other]);
    expect(result.groups.map((g) => g.groupId)).toEqual(["login"]);
    const both = findSwaps(one([change("login", "sign in")]), [LOGIN, other]);
    expect(both.groups.map((g) => g.groupId)).toEqual(["second"]);
    const shared: VariantGroup = {
      id: "third",
      kind: "synonym",
      variants: ["login", "log in"],
      source: "team",
    };
    const twice = findSwaps(one([change("login", "log in")]), [LOGIN, shared]);
    expect(twice.groups.map((g) => g.groupId)).toEqual(["login", "third"]);
    expect(twice.groups.every((g) => g.commits === 1)).toBe(true);
  });

  it("counts a commit once when it swaps the same words in many docs", () => {
    const commits = [
      commitOf("c1", 100, [
        edit("a.md", [change("login", "log in"), change("login", "log in")]),
        edit("b.md", [change("login", "log in"), change("log in", "login")]),
      ]),
    ];
    const group = findSwaps(commits, [LOGIN]).groups[0];
    expect(group?.commits).toBe(1);
    expect(group?.directions.map((d) => [d.swaps, d.commits])).toEqual([
      [3, 1],
      [1, 1],
    ]);
  });

  it("keeps the first three examples without repeats", () => {
    const changes = [
      change("login", "log in", { line: 1 }),
      change("login", "log in", { line: 1 }),
      change("login", "log in", { line: 2 }),
      change("login", "log in", { line: 3 }),
      change("login", "log in", { line: 4 }),
    ];
    const group = findSwaps(one(changes), [LOGIN]).groups[0];
    expect(group?.examples).toEqual([
      { commit: "c1", path: "a.md", line: 1 },
      { commit: "c1", path: "a.md", line: 2 },
      { commit: "c1", path: "a.md", line: 3 },
    ]);
    expect(group?.directions[0]?.swaps).toBe(5);
  });

  it("uses the newest commit time", () => {
    const commits = [
      commitOf("c2", 50, [edit("a.md", [change("login", "log in")])]),
      commitOf("c1", 900, [edit("a.md", [change("login", "log in")])]),
    ];
    expect(
      findSwaps(commits, [LOGIN]).groups[0]?.directions[0]?.newestTime,
    ).toBe(900);
  });
});

describe("findSwaps split pieces", () => {
  it("joins a swap the word diff split in two", () => {
    const changes = [
      change("log", "login"),
      change("in", "", { nextToPrevious: true }),
    ];
    const result = findSwaps(one(changes), [LOGIN]);
    expect(result.groups[0]?.directions).toEqual([
      { from: "log in", to: "login", swaps: 1, commits: 1, newestTime: 100 },
    ]);
    expect(result.candidates).toEqual([]);
  });

  it("joins the mirror shape", () => {
    const changes = [
      change("login", "log"),
      change("", "in", { nextToPrevious: true }),
    ];
    const result = findSwaps(one(changes), [LOGIN]);
    expect(result.groups[0]?.directions[0]).toMatchObject({
      from: "login",
      to: "log in",
      swaps: 1,
    });
  });

  it("joins pieces with the same spelling key when no group knows them", () => {
    const changes = [
      change("set", "setup"),
      change("up", "", { nextToPrevious: true }),
    ];
    const result = findSwaps(one(changes), []);
    expect(result.candidates.map((c) => c.words)).toEqual([
      ["set up", "setup"],
    ]);
    expect(result.candidates[0]?.directions[0]?.swaps).toBe(1);
  });

  it("keeps pieces apart when they do not join into one swap", () => {
    const changes = [
      change("click", "select"),
      change("button", "key", { nextToPrevious: true }),
    ];
    const result = findSwaps(one(changes), []);
    expect(result.candidates.map((c) => c.words)).toEqual([
      ["button", "key"],
      ["click", "select"],
    ]);
  });

  it("does not join a piece that is not next to the previous one", () => {
    const changes = [change("log", "login"), change("in", "")];
    const result = findSwaps(one(changes), [LOGIN]);
    expect(result.groups).toEqual([]);
  });

  it("does not join a piece inside code", () => {
    const changes = [
      change("log", "login"),
      change("in", "", { nextToPrevious: true, inCode: true }),
    ];
    const result = findSwaps(one(changes), [LOGIN]);
    expect(result.groups).toEqual([]);
    expect(result.inCode).toBe(1);
  });
});

describe("findSwaps markup", () => {
  it("counts a change in markup and does not use it", () => {
    const changes = [change("login", "log in", { inMarkup: true })];
    const result = findSwaps(one(changes), [LOGIN]);
    expect(result.inMarkup).toBe(1);
    expect(result.inCode).toBe(0);
    expect(result.groups).toEqual([]);
    expect(result.candidates).toEqual([]);
  });

  it("gives no candidate for a pair seen only inside link targets", () => {
    const commits = [
      commitOf("c2", 200, [
        edit("a.md", [change("blob", "tree", { inMarkup: true })]),
      ]),
      commitOf("c1", 100, [
        edit("b.md", [change("blob", "tree", { inMarkup: true })]),
      ]),
    ];
    const result = findSwaps(commits, []);
    expect(result.candidates).toEqual([]);
    expect(result.inMarkup).toBe(2);
  });

  it("still gives a candidate when the same pair is seen in prose", () => {
    const commits = [
      commitOf("c2", 200, [
        edit("a.md", [change("blob", "tree", { inMarkup: true })]),
      ]),
      commitOf("c1", 100, [edit("b.md", [change("blob", "tree")])]),
    ];
    const result = findSwaps(commits, []);
    expect(result.candidates.map((pair) => pair.commits)).toEqual([1]);
    expect(result.inMarkup).toBe(1);
  });

  it("does not join a piece inside markup", () => {
    const changes = [
      change("log", "login"),
      change("in", "", { nextToPrevious: true, inMarkup: true }),
    ];
    const result = findSwaps(one(changes), [LOGIN]);
    expect(result.groups).toEqual([]);
    expect(result.inMarkup).toBe(1);
  });

  it("joins a piece that is not in markup (control)", () => {
    const changes = [
      change("log", "login"),
      change("in", "", { nextToPrevious: true }),
    ];
    const result = findSwaps(one(changes), [LOGIN]);
    expect(result.groups.map((g) => g.groupId)).toEqual(["login"]);
    expect(result.inMarkup).toBe(0);
  });
});

describe("findSwaps what is not a swap", () => {
  it("ignores a change of case only", () => {
    const result = findSwaps(one([change("Login", "login")]), [LOGIN]);
    expect(result.groups).toEqual([]);
    expect(result.candidates).toEqual([]);
  });

  it("counts a change in code and does not use it", () => {
    const changes = [change("login", "log in", { inCode: true })];
    const result = findSwaps(one(changes), [LOGIN]);
    expect(result.inCode).toBe(1);
    expect(result.groups).toEqual([]);
    expect(result.candidates).toEqual([]);
  });

  it("ignores additions and removals", () => {
    const result = findSwaps(one([change("", "login"), change("login", "")]), [
      LOGIN,
    ]);
    expect(result.groups).toEqual([]);
    expect(result.candidates).toEqual([]);
  });

  it("ignores sides with digits, symbols and backticks", () => {
    const changes = [
      change("step 1", "step 2"),
      change("`alpha`", "`beta`"),
      change("alpha!", "beta"),
      change("alpha", "beta."),
      change("--", "- -"),
    ];
    const result = findSwaps(one(changes), []);
    expect(result.candidates).toEqual([]);
  });

  it("ignores a side over three words and keeps three", () => {
    const over = findSwaps(one([change("one two three four", "alpha")]), []);
    expect(over.candidates).toEqual([]);
    const kept = findSwaps(one([change("one two three", "alpha")]), []);
    expect(kept.candidates).toHaveLength(1);
  });

  it("ignores swaps of small words", () => {
    const changes = [
      change("a", "the"),
      change("in", "on"),
      change("should", "must"),
      change("there", "here"),
      change("the", "alpha"),
    ];
    const result = findSwaps(one(changes), []);
    expect(result.candidates).toEqual([]);
  });

  it("ignores two forms of one word", () => {
    const changes = [
      change("click", "clicks"),
      change("log in", "logged in"),
      change("clicked", "click"),
    ];
    const result = findSwaps(one(changes), []);
    expect(result.candidates).toEqual([]);
  });
});

describe("findSwaps candidate pairs", () => {
  it("keeps e-mail to email as a candidate when no group has it", () => {
    const result = findSwaps(one([change("e-mail", "email")]), []);
    expect(result.candidates).toHaveLength(1);
    const pair = result.candidates[0];
    expect(pair?.words).toEqual(["e-mail", "email"]);
    expect(pair?.directions).toEqual([
      { from: "e-mail", to: "email", swaps: 1, commits: 1, newestTime: 100 },
    ]);
  });

  it("writes the pair in swap spelling", () => {
    const soft = String.fromCodePoint(0xad);
    const dash = String.fromCodePoint(0x2010);
    const quote = String.fromCodePoint(0x2019);
    const result = findSwaps(
      one([change(`Pre${dash}Set${soft}`, `Don${quote}t  Care`)]),
      [],
    );
    expect(result.candidates[0]?.words).toEqual(["don't care", "pre-set"]);
  });

  it("trims small words at the ends of a pair", () => {
    const result = findSwaps(one([change("Click the", "Press")]), []);
    expect(result.candidates[0]?.words).toEqual(["click", "press"]);
  });

  it("counts both directions of a pair and its commits", () => {
    const commits = [
      commitOf("c2", 200, [
        edit("a.md", [change("click", "press"), change("click", "press")]),
      ]),
      commitOf("c1", 100, [edit("a.md", [change("press", "click")])]),
    ];
    const pair = findSwaps(commits, []).candidates[0];
    expect(pair?.commits).toBe(2);
    expect(pair?.directions).toEqual([
      { from: "click", to: "press", swaps: 2, commits: 1, newestTime: 200 },
      { from: "press", to: "click", swaps: 1, commits: 1, newestTime: 100 },
    ]);
  });

  it("stops adding pairs at the limit and counts the rest", () => {
    const changes = [
      change("alpha", "beta"),
      change("gamma", "delta"),
      change("alpha", "beta"),
      change("kappa", "sigma"),
      change("zeta", "theta"),
      change("beta", "alpha"),
    ];
    const result = findSwapsWithLimit(one(changes), [], 2);
    expect(result.candidates.map((c) => c.words)).toEqual([
      ["alpha", "beta"],
      ["delta", "gamma"],
    ]);
    expect(result.candidates[0]?.directions.map((d) => d.swaps)).toEqual([
      2, 1,
    ]);
    expect(result.pairsOverLimit).toBe(2);
  });

  it("keeps known groups when the pair limit is zero", () => {
    const result = findSwapsWithLimit(
      one([change("login", "log in"), change("alpha", "beta")]),
      [LOGIN],
      0,
    );
    expect(result.groups).toHaveLength(1);
    expect(result.candidates).toEqual([]);
    expect(result.pairsOverLimit).toBe(1);
  });
});

describe("findSwaps ordering", () => {
  it("lists groups in the order given", () => {
    const changes = [change("select", "click"), change("login", "log in")];
    const result = findSwaps(one(changes), [LOGIN, CLICK]);
    expect(result.groups.map((g) => g.groupId)).toEqual([
      "login",
      "click-select",
    ]);
    const reversed = findSwaps(one(changes), [CLICK, LOGIN]);
    expect(reversed.groups.map((g) => g.groupId)).toEqual([
      "click-select",
      "login",
    ]);
  });

  it("orders directions by swaps, then from, then to", () => {
    const group: VariantGroup = {
      id: "g",
      kind: "synonym",
      variants: ["b", "c", "a"],
      source: "team",
    };
    const changes = [
      change("c", "a"),
      change("b", "c"),
      change("b", "a"),
      change("a", "b"),
      change("a", "b"),
    ];
    const directions = findSwaps(one(changes), [group]).groups[0]?.directions;
    expect(directions?.map((d) => d.from + ">" + d.to)).toEqual([
      "a>b",
      "b>a",
      "b>c",
      "c>a",
    ]);
  });

  it("orders candidates by commits, then swaps, then words", () => {
    const commits = [
      commitOf("c2", 200, [
        edit("a.md", [
          change("mm", "nn"),
          change("mm", "nn"),
          change("mm", "nn"),
          change("bb", "cc"),
          change("aa", "dd"),
          change("aa", "ee"),
          change("aa", "ee"),
        ]),
      ]),
      commitOf("c1", 100, [edit("a.md", [change("bb", "cc")])]),
    ];
    const words = findSwaps(commits, []).candidates.map((c) =>
      c.words.join("|"),
    );
    expect(words).toEqual(["bb|cc", "mm|nn", "aa|ee", "aa|dd"]);
  });

  it("compares text by code unit, not by locale", () => {
    const changes = [change("zeta", "alpha"), change("Zed", "alpha")];
    const words = findSwaps(one(changes), []).candidates.map((c) => c.words);
    expect(words).toEqual([
      ["alpha", "zed"],
      ["alpha", "zeta"],
    ]);
    const mixed = findSwaps(one([change("b", "a2"), change("b", "a")]), []);
    expect(mixed.candidates).toEqual([]);
  });
});

describe("findSwaps edge input", () => {
  it("gives an empty result for no input", () => {
    const empty = {
      groups: [],
      candidates: [],
      pairsOverLimit: 0,
      inCode: 0,
      inMarkup: 0,
    };
    expect(findSwaps([], [])).toEqual(empty);
    expect(findSwaps([], [LOGIN])).toEqual(empty);
    expect(findSwaps(one([]), [LOGIN])).toEqual(empty);
  });

  it("does not change its input", () => {
    const commits = one([change("login", "log in")]);
    const copy = structuredClone(commits);
    findSwaps(commits, [LOGIN]);
    expect(commits).toEqual(copy);
  });
});
