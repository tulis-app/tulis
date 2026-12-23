import {
  existsSync,
  mkdirSync,
  readFileSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { createTestRepo, type TestRepo } from "@tulis/testkit";
import { afterEach, describe, expect, it } from "vitest";
import { runCli } from "./run-cli.js";
import {
  capture,
  COMMIT_DATE,
  pendingListPath,
  savePendingList,
} from "./test-support.js";

const repos: TestRepo[] = [];
afterEach(() => {
  for (const repo of repos.splice(0)) {
    repo.cleanup();
  }
});

const A = "ab".repeat(20);
const ESC = String.fromCodePoint(0x1b);
const BIDI = String.fromCodePoint(0x202e);

async function newRepo(files: Record<string, string> = {}): Promise<TestRepo> {
  const repo = await createTestRepo();
  repos.push(repo);
  await repo.commit({
    message: "docs",
    files: { "docs/a.md": "# A\n\nHello there.\n", ...files },
    date: COMMIT_DATE,
  });
  return repo;
}

interface Pair {
  readonly id: string;
  readonly words: readonly [string, string];
  readonly templates?: {
    readonly templatePairs: number;
    readonly docs: number;
    readonly first?: string;
    readonly second?: string;
  };
  readonly commits?: number;
  readonly path?: string;
}

/** The text of a hand-written pending.json. */
function pendingText(pairs: readonly Pair[], overLimit = 0): string {
  return JSON.stringify({
    groups: pairs.map((pair) => ({
      id: pair.id,
      words: pair.words,
      templates:
        pair.templates === undefined
          ? null
          : {
              templatePairs: pair.templates.templatePairs,
              docs: pair.templates.docs,
              examples:
                pair.templates.first === undefined ||
                pair.templates.second === undefined
                  ? []
                  : [
                      {
                        first: pair.templates.first,
                        second: pair.templates.second,
                      },
                    ],
            },
      history:
        pair.commits === undefined
          ? null
          : {
              directions: [
                {
                  from: pair.words[0],
                  to: pair.words[1],
                  swaps: pair.commits,
                  commits: pair.commits,
                  newestTime: 5,
                },
              ],
              commits: pair.commits,
              examples: [
                { commit: A, path: pair.path ?? "docs/a.md", line: 12 },
              ],
            },
    })),
    overLimit,
  });
}

function savePending(repo: TestRepo, text: string): void {
  savePendingList(repo, text);
}

function variantsFile(repo: TestRepo): string {
  return readFileSync(join(repo.dir, ".tulis", "variants.yaml"), "utf8");
}

const CLICK_SELECT: Pair = {
  id: "click-select",
  words: ["click", "select"],
  templates: {
    templatePairs: 3,
    docs: 4,
    first: "Click the {UI} button.",
    second: "Select the {UI} button.",
  },
  commits: 2,
};

const LIST_FOOTER = [
  "  One by one  tulis variants review",
  "  Accept      tulis variants accept <ID>",
  "  Reject      tulis variants reject <ID>",
];

describe("tulis variants", () => {
  it("lists a pair with both kinds of evidence", async () => {
    const repo = await newRepo();
    savePending(repo, pendingText([CLICK_SELECT]));
    const run = capture(repo.dir);
    expect(await runCli(["variants"], run.io)).toBe(0);
    expect(run.stdout()).toBe(
      [
        "1 suggested word pair",
        "",
        "  Words          Sentences  Pages  Edits  ID",
        "  ----------------------------------------------------",
        "  click, select          3      4      2  click-select",
        "",
        ...LIST_FOOTER,
        "",
      ].join("\n"),
    );
  });

  it("lists several pairs, one kind of evidence each, singular counts, and the over-limit line", async () => {
    const repo = await newRepo();
    savePending(
      repo,
      pendingText(
        [
          {
            id: "tap-touch",
            words: ["tap", "touch"],
            templates: {
              templatePairs: 1,
              docs: 1,
              first: "Tap it.",
              second: "Touch it.",
            },
          },
          { id: "open-view", words: ["open", "view"], commits: 1 },
          CLICK_SELECT,
        ],
        7,
      ),
    );
    const run = capture(repo.dir);
    expect(await runCli(["variants"], run.io)).toBe(0);
    expect(run.stdout()).toBe(
      [
        "3 suggested word pairs",
        "",
        "  Words          Sentences  Pages  Edits  ID",
        "  ----------------------------------------------------",
        "  tap, touch             1      1      -  tap-touch",
        "  open, view             -      -      1  open-view",
        "  click, select          3      4      2  click-select",
        "  + 7 weaker pairs not shown",
        "",
        ...LIST_FOOTER,
        "",
      ].join("\n"),
    );
  });

  it("says so when no list is saved yet, with exit 0", async () => {
    const repo = await newRepo();
    const run = capture(repo.dir);
    expect(await runCli(["variants"], run.io)).toBe(0);
    expect(run.stdout()).toBe("No word pairs yet. Run tulis index first.\n");
  });

  it("says so when every saved pair is settled now, with exit 0", async () => {
    const repo = await newRepo({
      ".tulis/variants.yaml":
        "version: 1\nrejected:\n  - variants: [Select, CLICK]\n",
    });
    savePending(repo, pendingText([CLICK_SELECT]));
    const run = capture(repo.dir);
    expect(await runCli(["variants"], run.io)).toBe(0);
    expect(run.stdout()).toBe("No word pairs to suggest.\n");
  });

  it("never deletes the cache, even when the word groups changed", async () => {
    const repo = await newRepo();
    savePending(repo, pendingText([CLICK_SELECT]));
    expect(
      await runCli(
        ["variants", "accept", "click-select"],
        capture(repo.dir).io,
      ),
    ).toBe(0);
    const run = capture(repo.dir);
    expect(await runCli(["variants"], run.io)).toBe(0);
    expect(run.stdout()).toContain("No word pairs to suggest.");
    expect(existsSync(pendingListPath(repo))).toBe(true);
  });

  it("prints example texts and paths safely (words with such characters are never listed)", async () => {
    const repo = await newRepo();
    const bad = `bad${ESC}[31m`;
    savePending(
      repo,
      pendingText([
        {
          id: "x-y",
          words: ["alpha", "bravo"],
          templates: {
            templatePairs: 2,
            docs: 2,
            first: `Use ${bad}.`,
            second: `Use evil${BIDI}.`,
          },
          commits: 2,
          path: `docs/${ESC}[1m.md`,
        },
      ]),
    );
    const run = capture(repo.dir);
    expect(await runCli(["variants"], run.io)).toBe(0);
    expect(run.stdout()).not.toContain(ESC);
    expect(run.stdout()).not.toContain(BIDI);
    expect(run.stdout()).toContain("alpha, bravo");

    // The review is what shows the examples and the path.
    const review = capture(repo.dir);
    const prompt = {
      interactive: true,
      ask: () => Promise.resolve("q"),
      close: () => undefined,
    };
    expect(await runCli(["variants", "review"], { ...review.io, prompt })).toBe(
      0,
    );
    expect(review.stdout()).not.toContain(ESC);
    expect(review.stdout()).not.toContain(BIDI);
    expect(review.stdout()).toContain('"Use bad?[31m.", "Use evil?."');
    expect(review.stdout()).toContain("docs/?[1m.md:12");
  });
});

describe("tulis variants accept", () => {
  it("adds the group and says what to do next", async () => {
    const repo = await newRepo();
    savePending(repo, pendingText([CLICK_SELECT]));
    const run = capture(repo.dir);
    expect(await runCli(["variants", "accept", "click-select"], run.io)).toBe(
      0,
    );
    expect(run.stdout()).toBe(
      [
        "Added click, select as one word group (click-select)",
        "Commit .tulis/variants.yaml to share. The next run reads every doc again.",
        "",
      ].join("\n"),
    );
    expect(variantsFile(repo)).toBe(
      [
        "# Team word groups for Tulis.",
        "# A group with the same id as a built-in group replaces it.",
        "# An entry with only an id and `enabled: false` switches a group off.",
        "version: 1",
        "groups:",
        "  - id: click-select",
        "    kind: synonym",
        '    variants: ["click", "select"]',
        "    source: discovered",
        "",
      ].join("\n"),
    );
  });

  it("keeps the comments of an existing file byte for byte", async () => {
    const before = [
      "# Our words.",
      "version: 1",
      "",
      "groups:",
      "  # The sign-in word.",
      "  - id: mine",
      "    kind: synonym",
      "    variants: [alpha, beta]",
      "",
      "# Turned down.",
      "rejected:",
      "  - variants: [one, two]",
      "",
    ].join("\n");
    const repo = await newRepo({ ".tulis/variants.yaml": before });
    savePending(repo, pendingText([CLICK_SELECT]));
    expect(
      await runCli(
        ["variants", "accept", "click-select"],
        capture(repo.dir).io,
      ),
    ).toBe(0);
    const after = variantsFile(repo);
    expect(after).toContain("# Our words.");
    expect(after).toContain("  # The sign-in word.");
    expect(after).toContain("# Turned down.");
    expect(after).toContain("  - variants: [one, two]");
    expect(after).toContain(
      '  - id: click-select\n    kind: synonym\n    variants: ["click", "select"]\n    source: discovered\n',
    );
    expect(after.replace(/ {2}- id: click-select\n.*\n.*\n.*\n/u, "")).toBe(
      before,
    );
  });

  it("names a shipped group the pair switches off", async () => {
    const repo = await newRepo();
    savePending(
      repo,
      pendingText([
        { id: "login-enter", words: ["enter", "login"], commits: 2 },
      ]),
    );
    const run = capture(repo.dir);
    expect(await runCli(["variants", "accept", "login-enter"], run.io)).toBe(0);
    expect(run.stdout().split("\n")).toEqual([
      "Added enter, login as one word group (login-enter)",
      'This switches off the built-in group "login" (login, log in). Its words are no longer checked unless you add them to one of your groups.',
      "Commit .tulis/variants.yaml to share. The next run reads every doc again.",
      "",
    ]);
  });

  it("does not name a shipped group when no word is shared", async () => {
    const repo = await newRepo();
    savePending(repo, pendingText([CLICK_SELECT]));
    const run = capture(repo.dir);
    await runCli(["variants", "accept", "click-select"], run.io);
    expect(run.stdout()).not.toContain("switches off");
  });

  it("gives exit 2 and a line on stderr for an unknown ID", async () => {
    const repo = await newRepo();
    savePending(repo, pendingText([CLICK_SELECT]));
    const run = capture(repo.dir);
    expect(await runCli(["variants", "accept", "nope"], run.io)).toBe(2);
    expect(run.stdout()).toBe("");
    expect(run.stderr()).toBe(
      'No pair with the ID "nope". See the list: tulis variants\n',
    );
    expect(existsSync(join(repo.dir, ".tulis"))).toBe(false);
  });

  it("gives exit 2 when no list is saved", async () => {
    const repo = await newRepo();
    const run = capture(repo.dir);
    expect(await runCli(["variants", "accept", "a-b"], run.io)).toBe(2);
    expect(run.stdout()).toBe("");
    expect(run.stderr()).toBe("No word pairs yet. Run tulis index first.\n");
  });

  it("refuses when an entry with the ID is already in the file", async () => {
    // A switched-off entry is not a word group in use, so the list still shows the pair.
    const repo = await newRepo({
      ".tulis/variants.yaml":
        "version: 1\ngroups:\n  - id: click-select\n    enabled: false\n",
    });
    savePending(repo, pendingText([CLICK_SELECT]));
    const run = capture(repo.dir);
    expect(await runCli(["variants", "accept", "click-select"], run.io)).toBe(
      2,
    );
    expect(run.stdout()).toBe("");
    expect(run.stderr().split("\n")[0]).toBe(
      'Not added: .tulis/variants.yaml already has the ID "click-select". Rename or remove that entry first.',
    );
  });

  it.skipIf(process.platform === "win32")(
    "gives the writer's reason when the file can't be changed",
    async () => {
      const repo = await newRepo();
      const outside = join(repo.dir, "elsewhere.yaml");
      writeFileSync(outside, "version: 1\n");
      mkdirSync(join(repo.dir, ".tulis"));
      symlinkSync(outside, join(repo.dir, ".tulis", "variants.yaml"));
      savePending(repo, pendingText([CLICK_SELECT]));
      const run = capture(repo.dir);
      const code = await runCli(["variants", "accept", "click-select"], run.io);
      expect(code).toBe(2);
      expect(run.stdout()).toBe("");
      expect(run.stderr()).toBe(
        "Not saved: can't change .tulis/variants.yaml (The file is not a regular file).\n",
      );
      expect(readFileSync(outside, "utf8")).toBe("version: 1\n");
    },
  );

  it("does not list a pair the file can't hold, and its ID gives the unknown-ID line", async () => {
    const repo = await newRepo();
    const tooLong = "a".repeat(101);
    savePending(
      repo,
      pendingText([
        { id: "long-word", words: [tooLong, "bravo"], commits: 2 },
        CLICK_SELECT,
      ]),
    );
    const list = capture(repo.dir);
    expect(await runCli(["variants"], list.io)).toBe(0);
    expect(list.stdout()).toContain("1 suggested word pair\n");
    expect(list.stdout()).not.toContain(tooLong);
    expect(list.stdout()).not.toContain("long-word");
    const run = capture(repo.dir);
    expect(await runCli(["variants", "accept", "long-word"], run.io)).toBe(2);
    expect(run.stdout()).toBe("");
    expect(run.stderr()).toBe(
      'No pair with the ID "long-word". See the list: tulis variants\n',
    );
  });

  it("prints a hostile word and ID safely for a pair the file can't hold", async () => {
    const repo = await newRepo();
    savePending(
      repo,
      pendingText([
        { id: "x-y", words: [`bad${ESC}[31m`, `evil${BIDI}`], commits: 2 },
      ]),
    );
    const run = capture(repo.dir);
    expect(await runCli(["variants", "accept", "x-y"], run.io)).toBe(2);
    expect(run.stdout()).not.toContain(ESC);
    expect(run.stderr()).not.toContain(ESC);
    expect(run.stderr()).not.toContain(BIDI);
    const bad = capture(repo.dir);
    expect(
      await runCli(["variants", "accept", `a${ESC}b${BIDI}`], bad.io),
    ).toBe(2);
    expect(bad.stderr()).toContain("No pair with the ID");
    expect(bad.stderr()).not.toContain(ESC);
    expect(bad.stderr()).not.toContain(BIDI);
  });
});

describe("tulis variants reject", () => {
  it("adds the pair to the rejected list and the list no longer shows it", async () => {
    const repo = await newRepo();
    savePending(repo, pendingText([CLICK_SELECT]));
    const run = capture(repo.dir);
    expect(await runCli(["variants", "reject", "click-select"], run.io)).toBe(
      0,
    );
    expect(run.stdout()).toBe(
      [
        "Rejected click, select. Your team won't be asked again.",
        "Commit .tulis/variants.yaml to share.",
        "",
      ].join("\n"),
    );
    expect(variantsFile(repo)).toContain("rejected:");
    expect(variantsFile(repo)).toContain('variants: ["click", "select"]');
    const list = capture(repo.dir);
    expect(await runCli(["variants"], list.io)).toBe(0);
    expect(list.stdout()).toContain("No word pairs to suggest.");
    const again = capture(repo.dir);
    expect(await runCli(["variants", "reject", "click-select"], again.io)).toBe(
      2,
    );
  });

  it("gives exit 2 for an unknown ID and when no list is saved", async () => {
    const repo = await newRepo();
    const none = capture(repo.dir);
    expect(await runCli(["variants", "reject", "a-b"], none.io)).toBe(2);
    expect(none.stderr()).toContain("No word pairs yet.");
    savePending(repo, pendingText([CLICK_SELECT]));
    const unknown = capture(repo.dir);
    expect(await runCli(["variants", "reject", "a-b"], unknown.io)).toBe(2);
    expect(unknown.stderr()).toBe(
      'No pair with the ID "a-b". See the list: tulis variants\n',
    );
  });
});

describe("tulis variants help", () => {
  it("describes the command and both subcommands", async () => {
    const run = capture(process.cwd());
    expect(await runCli(["variants", "--help"], run.io)).toBe(0);
    expect(run.stdout().split("\n")).toEqual([
      "tulis variants",
      "",
      "See suggested word pairs",
      "",
      "  review              Answer the suggested pairs one at a time",
      "  accept <ID>         Add a suggested pair to your word groups",
      "  reject <ID>         Stop suggesting a pair, for your whole team",
      "  --format <format>   text (default) or json",
      "",
    ]);
  });
});

/** Sentences every guide holds, so each becomes a common pattern. */
const PATTERN_SENTENCES = [
  "Click the **Save** button.",
  "Select the **Save** button.",
  "Click the **Close** link now.",
  "Select the **Close** link now.",
];

function guide(n: number, own: string): string {
  return [
    `# Guide ${String(n)}`,
    "",
    ...PATTERN_SENTENCES.flatMap((sentence) => [sentence, ""]),
    own,
    "",
  ].join("\n");
}

describe("tulis variants after tulis index", () => {
  it(
    "lists the pair that index found, and accepting it removes it from the list",
    { timeout: 30_000 },
    async () => {
      const repo = await createTestRepo();
      repos.push(repo);
      const files: Record<string, string> = {};
      for (let n = 1; n <= 5; n += 1) {
        files[`docs/guide-${String(n)}.md`] = guide(
          n,
          n >= 4
            ? "Please click an option below."
            : `This guide covers topic ${String(n)}.`,
        );
      }
      await repo.commit({ message: "guides", files, date: COMMIT_DATE });
      for (const n of [4, 5]) {
        await repo.commit({
          message: `reword ${String(n)}`,
          files: {
            [`docs/guide-${String(n)}.md`]: guide(
              n,
              "Please select an option below.",
            ),
          },
          date: COMMIT_DATE,
        });
      }
      expect(await runCli(["index"], capture(repo.dir).io)).toBe(0);

      const run = capture(repo.dir);
      expect(await runCli(["variants"], run.io)).toBe(0);
      const lines = run.stdout().split("\n");
      expect(lines[0]).toBe("1 suggested word pair");
      // Both kinds of evidence: two edits, and sentences that differ.
      expect(lines[4]).toMatch(
        /^ {2}click, select +\d+ +\d+ +2 {2}click-select$/,
      );
      expect(run.stdout().endsWith(`\n\n${LIST_FOOTER.join("\n")}\n`)).toBe(
        true,
      );

      expect(
        await runCli(
          ["variants", "accept", "click-select"],
          capture(repo.dir).io,
        ),
      ).toBe(0);
      const after = capture(repo.dir);
      expect(await runCli(["variants"], after.io)).toBe(0);
      expect(after.stdout()).toContain("No word pairs to suggest.");
      expect(existsSync(pendingListPath(repo))).toBe(true);
    },
  );
});
