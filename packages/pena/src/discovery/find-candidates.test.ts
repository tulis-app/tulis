import { describe, expect, it } from "vitest";
import type {
  CandidateGroup,
  CandidateOptions,
  ExampleRef,
  RepoSpellings,
  SpellingTally,
} from "./discovery-types.js";
import { findCandidates } from "./find-candidates.js";

type Entry = readonly [spelling: string, uses: number, docs: number];

const NO_EXAMPLES: readonly ExampleRef[] = [];

function example(path: string, line: number): ExampleRef {
  return { path, blobId: "b" + String(line), line, column: 1 };
}

function repo(
  name: string,
  entries: readonly Entry[],
  examples: Readonly<Record<string, readonly ExampleRef[]>> = {},
): RepoSpellings {
  const spellings = new Map<string, SpellingTally>();
  for (const [spelling, uses, docs] of entries) {
    spellings.set(spelling, {
      uses,
      docs,
      examples: examples[spelling] ?? NO_EXAMPLES,
    });
  }
  return { repo: name, docsCounted: 10, spellings, truncated: false };
}

function count(
  name: string,
  uses: number,
  docs: number,
  examples: readonly ExampleRef[] = NO_EXAMPLES,
) {
  return { repo: name, uses, docs, examples };
}

/** Two spellings of one key: "kolo" and "ko lo". */
function pair(key: string, uses: number, docs = 2): readonly Entry[] {
  return [
    [key, uses, docs],
    [key.slice(0, 2) + " " + key.slice(2), uses, docs],
  ];
}

function keys(groups: readonly CandidateGroup[]): string[] {
  return groups.map((group) => group.key);
}

function names(group: CandidateGroup | undefined): string[] {
  return (group?.spellings ?? []).map((entry) => entry.spelling);
}

describe("the fixed case", () => {
  const setupExample = example("docs/a.md", 3);
  const backupExample = example("docs/b/c.md", 9);
  const alpha = repo(
    "alpha",
    [
      ["setup", 10, 5],
      ["set up", 20, 8],
      ["set-up", 1, 1],
      ["backup", 6, 3],
      ["backups", 4, 2],
      ["back up", 3, 2],
      ["backed up", 3, 3],
      ["away", 50, 20],
      ["a way", 5, 4],
      ["filesystem", 4, 2],
      ["file system", 3, 2],
    ],
    { setup: [setupExample], backup: [backupExample] },
  );
  const beta = repo("beta", [
    ["setup", 3, 2],
    ["set up", 5, 3],
    ["backup", 2, 2],
    ["file system", 9, 4],
  ]);

  it("gives the three groups in order", () => {
    const groups = findCandidates([alpha, beta]);
    expect(groups).toEqual([
      {
        key: "setup",
        kind: "verb-noun",
        spellings: [
          {
            spelling: "set up",
            repos: [count("alpha", 20, 8), count("beta", 5, 3)],
            forms: [],
          },
          {
            spelling: "setup",
            repos: [count("alpha", 10, 5, [setupExample]), count("beta", 3, 2)],
            forms: [],
          },
        ],
        reposWithVariation: 2,
        reposUsing: 2,
        uses: 38,
      },
      {
        key: "backup",
        kind: "verb-noun",
        spellings: [
          {
            spelling: "backup",
            repos: [count("alpha", 6, 3, [backupExample]), count("beta", 2, 2)],
            forms: [{ spelling: "backups", repos: [count("alpha", 4, 2)] }],
          },
          {
            spelling: "back up",
            repos: [count("alpha", 3, 2)],
            forms: [{ spelling: "backed up", repos: [count("alpha", 3, 3)] }],
          },
        ],
        reposWithVariation: 1,
        reposUsing: 2,
        uses: 18,
      },
      {
        key: "filesystem",
        kind: "spelling",
        spellings: [
          {
            spelling: "file system",
            repos: [count("alpha", 3, 2), count("beta", 9, 4)],
            forms: [],
          },
          {
            spelling: "filesystem",
            repos: [count("alpha", 4, 2)],
            forms: [],
          },
        ],
        reposWithVariation: 1,
        reposUsing: 2,
        uses: 16,
      },
    ]);
  });

  it("passes examples through unchanged", () => {
    const groups = findCandidates([alpha, beta]);
    const setup = groups[0]?.spellings[1];
    expect(setup?.repos[0]?.examples).toStrictEqual([setupExample]);
  });
});

describe("empty input", () => {
  it("gives an empty list", () => {
    expect(findCandidates([])).toEqual([]);
    expect(findCandidates([repo("alpha", [])])).toEqual([]);
  });
});

describe("thresholds", () => {
  it("minUses: a spelling with exactly the minimum is kept", () => {
    const repos = [
      repo("a", [
        ["setup", 3, 2],
        ["set up", 2, 2],
      ]),
    ];
    expect(findCandidates(repos)).toEqual([]);
    expect(keys(findCandidates(repos, { minUses: 2 }))).toEqual(["setup"]);
    expect(findCandidates(repos, { minUses: 3 })).toEqual([]);
  });

  it("minUses: adds uses up over repos", () => {
    const repos = [
      repo("a", [
        ["setup", 2, 1],
        ["set up", 3, 2],
      ]),
      repo("b", [["setup", 1, 1]]),
    ];
    expect(names(findCandidates(repos)[0])).toEqual(["set up", "setup"]);
    expect(findCandidates(repos, { minUses: 4 })).toEqual([]);
  });

  it("minDocs: a spelling with exactly the minimum is kept", () => {
    const repos = [
      repo("a", [
        ["setup", 5, 2],
        ["set up", 5, 1],
      ]),
    ];
    expect(findCandidates(repos)).toEqual([]);
    expect(keys(findCandidates(repos, { minDocs: 1 }))).toEqual(["setup"]);
    expect(findCandidates(repos, { minDocs: 3 })).toEqual([]);
  });

  it("minDocs: adds docs up over repos", () => {
    const repos = [
      repo("a", [
        ["setup", 5, 1],
        ["set up", 5, 2],
      ]),
      repo("b", [["setup", 5, 1]]),
    ];
    expect(keys(findCandidates(repos))).toEqual(["setup"]);
  });

  it("minKeyLength: a key of exactly the minimum is kept", () => {
    const repos = [
      repo("a", [
        ["ssh", 5, 3],
        ["s sh", 5, 3],
      ]),
    ];
    expect(findCandidates(repos)).toEqual([]);
    expect(keys(findCandidates(repos, { minKeyLength: 3 }))).toEqual(["ssh"]);
    expect(findCandidates(repos, { minKeyLength: 4 })).toEqual([]);
  });

  it("minKeyLength: the default of 4 keeps a key of 4", () => {
    const repos = [
      repo("a", [
        ["koko", 5, 3],
        ["ko-ko", 5, 3],
      ]),
    ];
    expect(keys(findCandidates(repos))).toEqual(["koko"]);
  });

  it("counts the key without spaces and hyphens", () => {
    const repos = [
      repo("a", [
        ["x-y", 5, 3],
        ["x y", 5, 3],
        ["xy", 5, 3],
      ]),
    ];
    expect(findCandidates(repos, { minKeyLength: 3 })).toEqual([]);
    expect(keys(findCandidates(repos, { minKeyLength: 2 }))).toEqual(["xy"]);
  });
});

describe("accidental splits", () => {
  it("keeps to do beside to-do and todo", () => {
    const repos = [
      repo("a", [
        ["todo", 5, 3],
        ["to-do", 5, 3],
        ["to do", 5, 3],
      ]),
    ];
    const group = findCandidates(repos)[0];
    expect(names(group)).toEqual(["to do", "to-do", "todo"]);
  });

  it("drops can not beside cannot", () => {
    const repos = [
      repo("a", [
        ["cannot", 5, 3],
        ["can not", 9, 3],
      ]),
    ];
    expect(findCandidates(repos)).toEqual([]);
  });

  it("drops a way and in to", () => {
    const repos = [
      repo("a", [
        ["away", 5, 3],
        ["a way", 9, 3],
        ["into", 5, 3],
        ["in to", 9, 3],
      ]),
    ];
    expect(findCandidates(repos)).toEqual([]);
  });

  it("drops the forms of a dropped split with it", () => {
    const repos = [
      repo("a", [
        ["a way", 9, 3],
        ["a ways", 9, 3],
        ["away", 5, 3],
        ["file system", 5, 3],
        ["filesystem", 5, 3],
      ]),
    ];
    expect(keys(findCandidates(repos))).toEqual(["filesystem"]);
  });

  it("keeps a group that still has two spellings after a drop", () => {
    const repos = [
      repo("a", [
        ["setup", 5, 3],
        ["set up", 5, 3],
        ["se tup", 5, 3],
        ["set-up", 5, 3],
      ]),
    ];
    expect(names(findCandidates(repos)[0])).toEqual([
      "se tup",
      "set up",
      "set-up",
      "setup",
    ]);
  });
});

describe("candidate rules", () => {
  it("needs two base spellings", () => {
    expect(findCandidates([repo("a", [["setup", 9, 4]])])).toEqual([]);
  });

  it("needs a spelling with no space", () => {
    const repos = [
      repo("a", [
        ["set up", 5, 3],
        ["se tup", 5, 3],
      ]),
    ];
    expect(findCandidates(repos)).toEqual([]);
  });

  it("accepts a hyphenated spelling as the one without a space", () => {
    const repos = [
      repo("a", [
        ["set up", 5, 3],
        ["set-up", 5, 3],
      ]),
    ];
    expect(keys(findCandidates(repos))).toEqual(["setup"]);
  });
});

describe("kind", () => {
  it.each([
    ["verb-noun for set up beside setup", ["setup", "set up"], "verb-noun"],
    [
      "spelling for a group with no particle spelling",
      ["filesystem", "file system"],
      "spelling",
    ],
    [
      "verb-noun when the one-word partner has a hyphen",
      ["set up", "set-up"],
      "verb-noun",
    ],
    [
      "spelling for two spellings with no particle",
      ["login", "log-in"],
      "spelling",
    ],
    ["spelling when the particle comes first", ["intro", "in tro"], "spelling"],
  ] as const)("is %s", (_name, spellings, kind) => {
    const repos = [
      repo(
        "a",
        spellings.map((word) => [word, 5, 3] as const),
      ),
    ];
    expect(findCandidates(repos)[0]?.kind).toBe(kind);
  });
});

describe("folding inflected forms", () => {
  it("folds a kept form under its base and drops its own group", () => {
    const repos = [
      repo("a", [
        ["setup", 5, 3],
        ["set up", 5, 3],
        ["setups", 4, 2],
      ]),
    ];
    const group = findCandidates(repos)[0];
    expect(keys(findCandidates(repos))).toEqual(["setup"]);
    expect(group?.spellings[0]?.spelling).toBe("setup");
    expect(group?.spellings[0]?.forms.map((form) => form.spelling)).toEqual([
      "setups",
    ]);
    expect(group?.uses).toBe(14);
  });

  it("leaves out forms below the thresholds", () => {
    const repos = [
      repo("a", [
        ["setup", 5, 3],
        ["set up", 5, 3],
        ["setups", 2, 2],
        ["setuped", 9, 1],
      ]),
    ];
    const group = findCandidates(repos)[0];
    expect(group?.spellings.flatMap((entry) => entry.forms)).toEqual([]);
    expect(group?.uses).toBe(10);
  });

  it.each([
    [
      "the smaller base comes first",
      ["open", "o pen", "opene", "o pene", "opened"],
    ],
    [
      "the smaller base comes last",
      ["opene", "o pene", "open", "o pen", "opened"],
    ],
  ])(
    "gives the form to the base with the smallest key when %s",
    (_name, order) => {
      const repos = [
        repo(
          "a",
          order.map((word) => [word, word === "opened" ? 4 : 5, 3] as const),
        ),
      ];
      const groups = findCandidates(repos);
      expect(keys(groups).sort()).toEqual(["open", "opene"]);
      const open = groups.find((group) => group.key === "open");
      const opene = groups.find((group) => group.key === "opene");
      expect(
        open?.spellings.find((entry) => entry.spelling === "open")?.forms,
      ).toEqual([{ spelling: "opened", repos: [count("a", 4, 3)] }]);
      expect(opene?.spellings.flatMap((entry) => entry.forms)).toEqual([]);
    },
  );

  it("never folds a spelling that has forms of its own", () => {
    const repos = [
      repo("a", [
        ["open", 5, 3],
        ["o pen", 5, 3],
        ["opened", 5, 3],
        ["o pened", 5, 3],
        ["openeds", 4, 3],
      ]),
    ];
    const groups = findCandidates(repos);
    expect(keys(groups).sort()).toEqual(["open", "opened"]);
    const open = groups.find((group) => group.key === "open");
    expect(open?.spellings.flatMap((entry) => entry.forms)).toEqual([]);
    const opened = groups.find((group) => group.key === "opened");
    expect(
      opened?.spellings
        .find((entry) => entry.spelling === "opened")
        ?.forms.map((form) => form.spelling),
    ).toEqual(["openeds"]);
  });

  it("does not fold a form with the same key", () => {
    const repos = [
      repo("a", [
        ["backup", 5, 3],
        ["back-up", 5, 3],
      ]),
    ];
    const group = findCandidates(repos)[0];
    expect(names(group)).toEqual(["back-up", "backup"]);
  });

  it("sorts forms by spelling", () => {
    const repos = [
      repo("a", [
        ["backup", 5, 3],
        ["back up", 5, 3],
        ["backups", 9, 3],
        ["backuped", 4, 3],
      ]),
    ];
    const base = findCandidates(repos)[0]?.spellings.find(
      (entry) => entry.spelling === "backup",
    );
    expect(base?.forms.map((form) => form.spelling)).toEqual([
      "backuped",
      "backups",
    ]);
  });

  it("keeps a base's own repos apart from its forms' counts", () => {
    const repos = [
      repo("a", [
        ["backup", 5, 3],
        ["back up", 5, 3],
      ]),
      repo("b", [["backups", 7, 3]]),
    ];
    const group = findCandidates(repos)[0];
    const base = group?.spellings.find((entry) => entry.spelling === "backup");
    expect(base?.repos).toEqual([count("a", 5, 3)]);
    expect(base?.forms[0]?.repos).toEqual([count("b", 7, 3)]);
    expect(group?.reposUsing).toBe(2);
    expect(group?.reposWithVariation).toBe(1);
  });

  it("counts a form's repo as use of its base for variation", () => {
    const repos = [
      repo("a", [
        ["backup", 5, 3],
        ["back up", 5, 3],
      ]),
      repo("b", [
        ["backups", 7, 3],
        ["back up", 1, 1],
      ]),
    ];
    const group = findCandidates(repos)[0];
    expect(group?.reposWithVariation).toBe(2);
  });
});

describe("repo counts", () => {
  it("lists repos with uses, in the order given", () => {
    const first = repo("zeta", [
      ["setup", 5, 3],
      ["set up", 5, 3],
    ]);
    const second = repo("alpha", [["setup", 1, 1]]);
    const third = repo("mid", [
      ["set up", 2, 1],
      ["setup", 0, 0],
    ]);
    const group = findCandidates([first, second, third])[0];
    const setup = group?.spellings.find((entry) => entry.spelling === "setup");
    expect(setup?.repos.map((entry) => entry.repo)).toEqual(["zeta", "alpha"]);
    const setUp = group?.spellings.find((entry) => entry.spelling === "set up");
    expect(setUp?.repos.map((entry) => entry.repo)).toEqual(["zeta", "mid"]);
  });
});

describe("order", () => {
  it("puts more repos with variation first, above using and uses", () => {
    const repos = [
      repo("a", [...pair("kolo", 3)]),
      repo("b", [["mola", 40, 2]]),
      repo("c", [["mo la", 40, 2]]),
    ];
    const result = findCandidates(repos);
    expect(result.map((group) => group.reposWithVariation)).toEqual([1, 0]);
    expect(keys(result)).toEqual(["kolo", "mola"]);
  });

  it("then puts more repos using first", () => {
    const repos = [
      repo("a", [...pair("kolo", 9), ...pair("mola", 3)]),
      repo("b", [["mola", 3, 2]]),
    ];
    const result = findCandidates(repos);
    expect(result.map((group) => group.reposWithVariation)).toEqual([1, 1]);
    expect(keys(result)).toEqual(["mola", "kolo"]);
  });

  it("then puts more uses first", () => {
    const repos = [repo("a", [...pair("kolo", 3), ...pair("mola", 8)])];
    expect(keys(findCandidates(repos))).toEqual(["mola", "kolo"]);
  });

  it("then sorts by key", () => {
    const repos = [
      repo("a", [...pair("zira", 3), ...pair("aqua", 3), ...pair("mola", 3)]),
    ];
    expect(keys(findCandidates(repos))).toEqual(["aqua", "mola", "zira"]);
    const reversed = [
      repo("a", [...pair("mola", 3), ...pair("aqua", 3), ...pair("zira", 3)]),
    ];
    expect(keys(findCandidates(reversed))).toEqual(["aqua", "mola", "zira"]);
  });

  it("sorts spellings by uses, then by spelling", () => {
    const repos = [
      repo("a", [
        ["kolo", 3, 2],
        ["ko lo", 3, 2],
        ["ko-lo", 3, 2],
      ]),
    ];
    expect(names(findCandidates(repos)[0])).toEqual(["ko lo", "ko-lo", "kolo"]);
    const unequal = [
      repo("a", [
        ["kolo", 9, 2],
        ["ko lo", 3, 2],
        ["ko-lo", 5, 2],
      ]),
    ];
    expect(names(findCandidates(unequal)[0])).toEqual([
      "kolo",
      "ko-lo",
      "ko lo",
    ]);
  });

  it("counts forms in a spelling's rank", () => {
    const repos = [
      repo("a", [
        ["backup", 4, 3],
        ["back up", 5, 3],
        ["backups", 4, 3],
      ]),
    ];
    expect(names(findCandidates(repos)[0])).toEqual(["backup", "back up"]);
  });

  it("gives the same output for a different map order", () => {
    const entries: readonly Entry[] = [
      ["backup", 6, 3],
      ["backups", 4, 2],
      ["back up", 3, 2],
      ["backed up", 3, 3],
      ...pair("kolo", 5),
      ["setup", 9, 4],
      ["set up", 9, 4],
      ["set-up", 9, 4],
    ];
    const reversed = [...entries].reverse();
    const forward = findCandidates([repo("a", entries), repo("b", entries)]);
    const backward = findCandidates([repo("a", reversed), repo("b", reversed)]);
    expect(backward).toEqual(forward);
    expect(findCandidates([repo("a", entries), repo("b", entries)])).toEqual(
      forward,
    );
  });
});

describe("input errors", () => {
  const repos = [repo("a", [["setup", 5, 3]])];
  const bad = [0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY];

  for (const name of ["minUses", "minDocs", "minKeyLength"] as const) {
    it(`rejects a bad ${name}`, () => {
      for (const value of bad) {
        const options: CandidateOptions = { [name]: value };
        expect(() => findCandidates(repos, options)).toThrow(RangeError);
        expect(() => findCandidates(repos, options)).toThrow(
          `${name} must be a whole number of at least 1.`,
        );
      }
    });

    it(`accepts ${name} of 1`, () => {
      const options: CandidateOptions = { [name]: 1 };
      expect(() => findCandidates(repos, options)).not.toThrow();
    });
  }

  it("rejects two repos with the same name", () => {
    const twice = [repo("a", []), repo("b", []), repo("a", [])];
    expect(() => findCandidates(twice)).toThrow(
      new Error("Each repo needs a different name."),
    );
  });

  it("checks options before repo names", () => {
    const twice = [repo("a", []), repo("a", [])];
    expect(() => findCandidates(twice, { minUses: 0 })).toThrow(RangeError);
  });
});
