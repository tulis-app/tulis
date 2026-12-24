import { describe, expect, it } from "vitest";
import type {
  CandidateGroup,
  CandidateSpelling,
  ExampleRef,
  RepoCount,
} from "./discovery-types.js";
import { parseYaml } from "../config/parse-yaml.js";
import { buildReview } from "./build-review.js";
import { carryDecisions } from "./review-carry.js";
import { parseReviewFile } from "./review-parse.js";
import { renderReviewFile } from "./review-render.js";
import type {
  Review,
  ReviewCandidate,
  ReviewDecisions,
  ReviewRepo,
} from "./review-types.js";

const REPOS: readonly ReviewRepo[] = [
  { name: "alpha", commit: "a".repeat(40), docs: 10 },
  { name: "beta", commit: "b".repeat(40), docs: 20 },
];

function ref(path: string, line: number, blobId = "blob"): ExampleRef {
  return { path, blobId, line, column: 1 };
}

function count(
  repo: string,
  uses: number,
  docs: number,
  examples: readonly ExampleRef[] = [],
): RepoCount {
  return { repo, uses, docs, examples };
}

function spelling(
  word: string,
  repos: readonly RepoCount[],
  forms: readonly { spelling: string; repos: readonly RepoCount[] }[] = [],
): CandidateSpelling {
  return { spelling: word, repos, forms };
}

function group(
  key: string,
  spellings: readonly CandidateSpelling[],
  kind: CandidateGroup["kind"] = "spelling",
): CandidateGroup {
  return {
    key,
    kind,
    spellings,
    reposWithVariation: 1,
    reposUsing: 2,
    uses: 9,
  };
}

function build(candidates: readonly CandidateGroup[], lines = new Map()) {
  return buildReview({ repos: REPOS, candidates, exampleLines: lines });
}

function simple(key: string, ...words: string[]): CandidateGroup {
  return group(
    key,
    words.map((word) => spelling(word, [count("alpha", 1, 1)])),
  );
}

describe("buildReview: proposed groups", () => {
  it("proposes a verb-noun group from a verb-noun candidate", () => {
    const review = build([
      group(
        "setup",
        [
          spelling("setup", [count("alpha", 3, 2)]),
          spelling("set up", [count("alpha", 4, 2)]),
        ],
        "verb-noun",
      ),
    ]);
    expect(review.candidates[0]?.group).toEqual({
      id: "setup",
      kind: "verb-noun",
      noun: "setup",
      verb: "set up",
    });
  });

  it("takes the first spelling with a space as the verb, the first without as the noun", () => {
    const review = build([
      group(
        "login",
        [
          spelling("log in", [count("alpha", 3, 2)]),
          spelling("login", [count("alpha", 3, 2)]),
          spelling("log-in", [count("alpha", 3, 2)]),
          spelling("logon now", [count("alpha", 3, 2)]),
        ],
        "verb-noun",
      ),
    ]);
    expect(review.candidates[0]?.group).toEqual({
      id: "login",
      kind: "verb-noun",
      noun: "login",
      verb: "log in",
    });
  });

  it("falls back to a synonym group when no noun or no verb is found", () => {
    const review = build([
      group(
        "aa",
        [
          spelling("a b", [count("alpha", 3, 2)]),
          spelling("c d", [count("alpha", 3, 2)]),
        ],
        "verb-noun",
      ),
    ]);
    expect(review.candidates[0]?.group).toEqual({
      id: "aa",
      kind: "synonym",
      variants: ["a b", "c d"],
    });
  });

  it("proposes a synonym group from a spelling candidate, in order", () => {
    const review = build([simple("dropdown", "dropdown", "drop-down")]);
    expect(review.candidates[0]?.group).toEqual({
      id: "dropdown",
      kind: "synonym",
      variants: ["dropdown", "drop-down"],
    });
  });

  it("keeps at most the first 20 spellings", () => {
    const words = Array.from({ length: 25 }, (_, i) => `w${String(i)}`);
    const review = build([simple("many", ...words)]);
    const proposed = review.candidates[0]?.group;
    expect(proposed?.kind === "synonym" ? proposed.variants : []).toEqual(
      words.slice(0, 20),
    );
  });
});

describe("buildReview: ids", () => {
  function ids(candidates: readonly CandidateGroup[]): string[] {
    return build(candidates).candidates.map((c) => c.group.id);
  }

  it.each([
    [
      "uses the key when it is a valid id",
      [simple("abc-12", "x y", "xy")],
      ["abc-12"],
    ],
    [
      "makes an id from the first spelling when the key is not a valid id",
      [simple("Odd Key!", "Wi-Fi  (Setup)!", "x")],
      ["wi-fi-setup"],
    ],
    [
      "uses a key longer than 64 characters only through the first spelling",
      [simple("k".repeat(70), "short", "x")],
      ["short"],
    ],
    ["uses group when nothing is left", [simple("!!", "???", "x")], ["group"]],
    [
      "makes ids unique with -2, -3",
      [simple("A!", "a", "x"), simple("a?", "a", "y"), simple("a.", "a", "z")],
      ["a", "a-2", "a-3"],
    ],
    [
      "cuts to 64 characters with no dash at the end",
      [simple("A!", `${"a".repeat(63)} b`, "x")],
      ["a".repeat(63)],
    ],
    [
      "keeps a suffixed id within 64 characters",
      [simple("A!", "a".repeat(80), "x"), simple("B!", "a".repeat(80), "y")],
      ["a".repeat(64), `${"a".repeat(62)}-2`],
    ],
  ] as const)("%s", (_name, candidates, expected) => {
    expect(ids(candidates)).toEqual(expected);
  });
});

describe("buildReview: counts and examples", () => {
  it("copies the candidate's numbers and starts undecided", () => {
    const review = build([simple("kolo", "kolo", "ko lo")]);
    expect(review.candidates[0]).toMatchObject({
      key: "kolo",
      decision: undefined,
      reposWithVariation: 1,
      reposUsing: 2,
      uses: 9,
      notFound: false,
    });
    expect(review.repos).toEqual(REPOS);
    expect(review.added).toEqual([]);
  });

  it("folds forms into uses and takes the largest docs, not the sum", () => {
    const review = build([
      group("setup", [
        spelling(
          "set up",
          [count("alpha", 10, 5), count("beta", 1, 1)],
          [
            { spelling: "setting up", repos: [count("alpha", 3, 7)] },
            { spelling: "sets up", repos: [count("beta", 2, 1)] },
          ],
        ),
        spelling("setup", [count("beta", 4, 2)]),
      ]),
    ]);
    const first = review.candidates[0]?.spellings[0];
    expect(first?.uses).toBe(16);
    expect(first?.forms).toEqual(["sets up", "setting up"]);
    expect(first?.repos.map((r) => [r.repo, r.uses, r.docs])).toEqual([
      ["alpha", 13, 7],
      ["beta", 3, 1],
    ]);
  });

  it("lists repos in the order of the input repos, not of the counts", () => {
    const review = build([
      group("kolo", [
        spelling("kolo", [count("beta", 1, 1), count("alpha", 1, 1)]),
        spelling("ko lo", [count("beta", 1, 1)]),
      ]),
    ]);
    expect(
      review.candidates[0]?.spellings[0]?.repos.map((r) => r.repo),
    ).toEqual(["alpha", "beta"]);
  });

  it("lists examples base first, then forms, and drops refs with no line", () => {
    const lines = new Map([
      [
        "alpha",
        new Map([
          ["b1:1:1", "first line"],
          ["b3:3:1", "form line"],
        ]),
      ],
    ]);
    const review = build(
      [
        group("kolo", [
          spelling(
            "kolo",
            [
              count("alpha", 3, 3, [
                ref("a.md", 1, "b1"),
                ref("b.md", 2, "b2"),
              ]),
            ],
            [
              {
                spelling: "kolos",
                repos: [count("alpha", 1, 1, [ref("c.md", 3, "b3")])],
              },
            ],
          ),
          spelling("ko lo", [count("alpha", 1, 1)]),
        ]),
      ],
      lines,
    );
    expect(review.candidates[0]?.spellings[0]?.repos[0]?.examples).toEqual([
      { path: "a.md", line: 1, text: "first line" },
      { path: "c.md", line: 3, text: "form line" },
    ]);
    expect(review.candidates[0]?.spellings[1]?.repos[0]?.examples).toEqual([]);
  });

  it("shows at most 3 example lines per repo, base lines first", () => {
    const lines = new Map([
      [
        "alpha",
        new Map([
          ["b1:1:1", "base one"],
          ["b2:2:1", "base two"],
          ["f1:3:1", "form one"],
          ["f2:4:1", "form two"],
          ["f3:5:1", "form three"],
        ]),
      ],
    ]);
    const review = build(
      [
        group("kolo", [
          spelling(
            "kolo",
            [
              count("alpha", 2, 2, [
                ref("a.md", 1, "b1"),
                ref("b.md", 2, "b2"),
              ]),
            ],
            [
              {
                spelling: "kolos",
                repos: [
                  count("alpha", 3, 3, [
                    ref("c.md", 3, "f1"),
                    ref("d.md", 4, "f2"),
                    ref("e.md", 5, "f3"),
                  ]),
                ],
              },
            ],
          ),
          spelling("ko lo", [count("alpha", 1, 1)]),
        ]),
      ],
      lines,
    );
    expect(
      review.candidates[0]?.spellings[0]?.repos[0]?.examples.map(
        (example) => example.text,
      ),
    ).toEqual(["base one", "base two", "form one"]);
  });

  it("keeps the order of the candidates", () => {
    const review = build([simple("zzzz", "a", "b"), simple("aaaa", "c", "d")]);
    expect(review.candidates.map((c) => c.key)).toEqual(["zzzz", "aaaa"]);
  });
});

const SMALL: Review = {
  repos: [
    {
      name: "kubernetes-website",
      commit: "7c81c4a67b17aa329f277a53b9e9111fb03b0ede",
      docs: 1727,
    },
  ],
  candidates: [
    {
      key: "setup",
      decision: undefined,
      group: { id: "setup", kind: "verb-noun", noun: "setup", verb: "set up" },
      reposWithVariation: 6,
      reposUsing: 6,
      uses: 8190,
      spellings: [
        {
          spelling: "set up",
          uses: 4210,
          forms: ["sets up", "setting up"],
          repos: [
            {
              repo: "kubernetes-website",
              uses: 812,
              docs: 301,
              examples: [
                {
                  path: "content/en/docs/setup/_index.md",
                  line: 12,
                  text: "you can set up a cluster",
                },
              ],
            },
          ],
        },
        {
          spelling: "setup",
          uses: 3980,
          forms: [],
          repos: [
            { repo: "kubernetes-website", uses: 5, docs: 2, examples: [] },
          ],
        },
      ],
      notFound: false,
    },
    {
      key: "dropdown",
      decision: "accept",
      group: {
        id: "dropdown",
        kind: "synonym",
        variants: ["dropdown", "drop-down"],
      },
      reposWithVariation: 1,
      reposUsing: 1,
      uses: 7,
      spellings: [],
      notFound: false,
    },
    {
      key: "e-mail",
      decision: "reject",
      group: { id: "email", kind: "synonym", variants: ["e-mail", "email"] },
      reposWithVariation: 0,
      reposUsing: 0,
      uses: 0,
      spellings: [],
      notFound: true,
    },
  ],
  added: [{ id: "extra", kind: "verb-noun", noun: "signin", verb: "sign in" }],
};

const SMALL_TEXT = `# Tulis discovery review, written by tulis discover on 2026-12-05.
# For each candidate, write accept or reject after "decision:".
# Leave it empty to decide later. Running tulis discover again keeps your decisions.
# Before accepting, you can change a group's id, kind and words.
# A synonym group lists its words under "variants". A verb-noun group has a "noun" and a "verb".
# Add groups discovery missed under "added" at the end, in the same format.
version: 1
repos:
  - name: "kubernetes-website"
    commit: "7c81c4a67b17aa329f277a53b9e9111fb03b0ede"
    docs: 1727
candidates:

  - key: "setup"
    decision:
    id: "setup"
    kind: verb-noun
    noun: "setup"
    verb: "set up"
    reposWithVariation: 6
    reposUsing: 6
    uses: 8190
    spellings:
      - spelling: "set up"
        uses: 4210
        forms: ["sets up", "setting up"]
        repos:
          - repo: "kubernetes-website"
            uses: 812
            docs: 301
            examples:
              - "content/en/docs/setup/_index.md:12: you can set up a cluster"
      - spelling: "setup"
        uses: 3980
        forms: []
        repos:
          - repo: "kubernetes-website"
            uses: 5
            docs: 2
            examples: []

  - key: "dropdown"
    decision: accept
    id: "dropdown"
    kind: synonym
    variants: ["dropdown", "drop-down"]
    reposWithVariation: 1
    reposUsing: 1
    uses: 7
    spellings: []

  # Not found in the latest run. Kept because you decided it.
  - key: "e-mail"
    decision: reject
    id: "email"
    kind: synonym
    variants: ["e-mail", "email"]
    reposWithVariation: 0
    reposUsing: 0
    uses: 0
    spellings: []

added:
  - id: "extra"
    kind: verb-noun
    noun: "signin"
    verb: "sign in"
`;

const render = (review: Review) =>
  renderReviewFile(review, { generatedOn: "2026-12-05" });

describe("renderReviewFile", () => {
  it("writes the exact layout", () => {
    expect(render(SMALL)).toBe(SMALL_TEXT);
  });

  it("writes empty lists", () => {
    const text = render({ repos: [], candidates: [], added: [] });
    expect(text).toContain("repos: []\ncandidates: []\n\nadded: []\n");
  });

  it("reads back what it wrote", () => {
    const result = parseReviewFile(SMALL_TEXT);
    expect(result.errors).toEqual([]);
    expect(result.decisions.candidates).toEqual([
      { key: "setup", decision: undefined, group: SMALL.candidates[0]?.group },
      {
        key: "dropdown",
        decision: "accept",
        group: SMALL.candidates[1]?.group,
      },
      { key: "e-mail", decision: "reject", group: SMALL.candidates[2]?.group },
    ]);
    expect(result.decisions.added).toEqual(SMALL.added);
  });

  it("keeps odd characters through a round trip", () => {
    const odd = [
      'say "hi"',
      "back\\slash",
      "has # hash",
      "colon: space",
      "- dash first",
      "café ünï 日本語",
      "tab\there",
    ];
    const review: Review = {
      repos: [{ name: odd[0] ?? "", commit: odd[2] ?? "", docs: 1 }],
      candidates: [
        {
          key: odd[3] ?? "",
          decision: "accept",
          group: { id: "odd", kind: "synonym", variants: odd.slice(0, 2) },
          reposWithVariation: 1,
          reposUsing: 1,
          uses: 1,
          spellings: [
            {
              spelling: odd[4] ?? "",
              uses: 1,
              forms: odd.slice(5),
              repos: [
                {
                  repo: odd[0] ?? "",
                  uses: 1,
                  docs: 1,
                  examples: [
                    { path: odd[1] ?? "", line: 3, text: odd.join(" ") },
                  ],
                },
              ],
            },
          ],
          notFound: false,
        },
        {
          key: odd[4] ?? "",
          decision: "reject",
          group: {
            id: "odd-2",
            kind: "verb-noun",
            noun: odd[5] ?? "",
            verb: odd[2] ?? "",
          },
          reposWithVariation: 0,
          reposUsing: 0,
          uses: 0,
          spellings: [],
          notFound: true,
        },
      ],
      added: [
        {
          id: "odd-3",
          kind: "synonym",
          variants: [odd[3] ?? "", odd[4] ?? ""],
        },
      ],
    };
    const result = parseReviewFile(render(review));
    expect(result.errors).toEqual([]);
    expect(result.decisions.candidates.map((c) => c.key)).toEqual([
      odd[3],
      odd[4],
    ]);
    expect(result.decisions.candidates[0]?.group).toEqual(
      review.candidates[0]?.group,
    );
    expect(result.decisions.candidates[1]?.group).toEqual(
      review.candidates[1]?.group,
    );
    expect(result.decisions.added).toEqual(review.added);
  });

  it("reads back a page path with line breaks", () => {
    // Over 40 characters, so the yaml package would split it over lines.
    const path =
      "guides/a folder name long enough\nto be split\n\nover lines.md";
    const lines = new Map([["alpha", new Map([["b:1:1", "A line."]])]]);
    const review = build(
      [
        group("kolo", [
          spelling("kolo", [count("alpha", 3, 3, [ref(path, 1, "b")])]),
          spelling("ko lo", [count("alpha", 1, 1)]),
        ]),
      ],
      lines,
    );
    const text = render(review);
    expect(parseReviewFile(text).errors).toEqual([]);
    expect(parseYaml(text, { maxBytes: 100_000 }).value).toMatchObject({
      candidates: [
        {
          spellings: [
            { repos: [{ examples: [`${path}:1: A line.`] }] },
            { repos: [{ examples: [] }] },
          ],
        },
      ],
    });
  });

  it("round trips a built review", () => {
    const lines = new Map([["alpha", new Map([["b:1:1", 'a "q" # x: y']])]]);
    const review = build(
      [
        group("kolo", [
          spelling("kolo", [count("alpha", 3, 3, [ref("a.md", 1, "b")])]),
          spelling("ko lo", [count("alpha", 1, 1)]),
        ]),
      ],
      lines,
    );
    const result = parseReviewFile(render(review));
    expect(result.errors).toEqual([]);
    expect(result.decisions.candidates[0]?.group).toEqual(
      review.candidates[0]?.group,
    );
  });
});

function decisions(
  candidates: ReviewDecisions["candidates"],
  added: ReviewDecisions["added"] = [],
): ReviewDecisions {
  return { candidates, added };
}

function groupOf(id: string, words: readonly string[] = ["x", "y"]) {
  return { id, kind: "synonym" as const, variants: words };
}

describe("carryDecisions", () => {
  const fresh = (): Review =>
    build([simple("aaaa", "aa", "a a"), simple("bbbb", "bb", "b b")]);

  it("takes the earlier decision and edited group for a matching key", () => {
    const edited = groupOf("mine", ["aa", "a a", "a-a"]);
    const carried = carryDecisions(
      fresh(),
      decisions([{ key: "aaaa", decision: "accept", group: edited }]),
    );
    expect(carried.review.candidates[0]).toMatchObject({
      key: "aaaa",
      decision: "accept",
      group: edited,
      notFound: false,
    });
    expect(carried.review.candidates[0]?.spellings).toHaveLength(2);
    expect(carried.review.candidates[1]?.decision).toBeUndefined();
    expect(carried.kept).toBe(1);
    expect(carried.notFound).toBe(0);
  });

  it("appends decided candidates that were not found, in earlier order", () => {
    const carried = carryDecisions(
      fresh(),
      decisions([
        { key: "gone2", decision: "reject", group: groupOf("g2") },
        { key: "aaaa", decision: "reject", group: groupOf("a") },
        { key: "gone1", decision: "accept", group: groupOf("g1") },
      ]),
    );
    const list = carried.review.candidates;
    expect(list.map((c) => c.key)).toEqual(["aaaa", "bbbb", "gone2", "gone1"]);
    const missing: ReviewCandidate | undefined = list[2];
    expect(missing).toEqual({
      key: "gone2",
      decision: "reject",
      group: groupOf("g2"),
      reposWithVariation: 0,
      reposUsing: 0,
      uses: 0,
      spellings: [],
      notFound: true,
    });
    expect(carried.kept).toBe(3);
    expect(carried.notFound).toBe(2);
  });

  it("does not carry undecided candidates", () => {
    const carried = carryDecisions(
      fresh(),
      decisions([
        { key: "aaaa", decision: undefined, group: groupOf("edited") },
        { key: "gone", decision: undefined, group: groupOf("gone") },
      ]),
    );
    expect(carried.review.candidates.map((c) => c.key)).toEqual([
      "aaaa",
      "bbbb",
    ]);
    expect(carried.review.candidates[0]?.group.id).toBe("aaaa");
    expect(carried.kept).toBe(0);
    expect(carried.notFound).toBe(0);
  });

  it("keeps added groups unchanged", () => {
    const added = [groupOf("extra")];
    const carried = carryDecisions(fresh(), decisions([], added));
    expect(carried.review.added).toEqual(added);
  });

  it("renames an undecided candidate whose id a decided group now uses", () => {
    const carried = carryDecisions(
      fresh(),
      decisions([{ key: "bbbb", decision: "accept", group: groupOf("aaaa") }]),
    );
    const [first, second] = carried.review.candidates;
    expect(first?.group.id).toBe("aaaa-2");
    expect(first?.decision).toBeUndefined();
    expect(second?.group.id).toBe("aaaa");
  });

  it("skips suffixes already taken, and ids of added groups", () => {
    const carried = carryDecisions(
      fresh(),
      decisions(
        [
          { key: "gone", decision: "accept", group: groupOf("aaaa") },
          { key: "gone2", decision: "accept", group: groupOf("aaaa-2") },
        ],
        [groupOf("aaaa-3")],
      ),
    );
    expect(carried.review.candidates[0]?.group.id).toBe("aaaa-4");
    expect(carried.review.candidates[1]?.group.id).toBe("bbbb");
  });

  it("never changes a decided id", () => {
    const carried = carryDecisions(
      fresh(),
      decisions([{ key: "aaaa", decision: "accept", group: groupOf("bbbb") }]),
    );
    expect(carried.review.candidates[0]?.group.id).toBe("bbbb");
    expect(carried.review.candidates[1]?.group.id).toBe("bbbb-2");
  });
});
