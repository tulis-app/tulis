import { mkdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createTestRepo, type TestRepo } from "@tulis/testkit";
import { afterEach, describe, expect, it, vi } from "vitest";
import { swapEvidenceFields } from "./commands/swap-json.js";
import { runCli } from "./run-cli.js";
import {
  capture,
  COMMIT_DATE,
  savePendingList,
  type Captured,
} from "./test-support.js";
import { readCliVersion } from "./version.js";

const forced = vi.hoisted(() => ({
  alreadyRejected: false,
  writeFails: false,
}));
vi.mock("@tulis/pena", async (importOriginal) => {
  const pena = await importOriginal<typeof import("@tulis/pena")>();
  return {
    ...pena,
    addConfirmedGroup: (...args: Parameters<typeof pena.addConfirmedGroup>) =>
      forced.writeFails
        ? Promise.reject(new Error("disk full"))
        : pena.addConfirmedGroup(...args),
    addRejectedGroup: (root: string, words: readonly string[]) =>
      forced.alreadyRejected
        ? Promise.resolve({ status: "already-present" as const })
        : pena.addRejectedGroup(root, words),
  };
});

const repos: TestRepo[] = [];
afterEach(() => {
  forced.alreadyRejected = false;
  forced.writeFails = false;
  for (const repo of repos.splice(0)) repo.cleanup();
});

const COMMIT = "ab".repeat(20);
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

const PENDING = {
  groups: [
    {
      id: "click-select",
      words: ["click", "select"],
      templates: {
        templatePairs: 3,
        docs: 4,
        examples: [
          {
            first: "Click the {UI} button.",
            second: "Select the {UI} button.",
          },
        ],
      },
      history: {
        directions: [
          {
            from: "click",
            to: "select",
            swaps: 3,
            commits: 2,
            newestTime: 1_767_268_800,
          },
        ],
        commits: 2,
        examples: [{ commit: COMMIT, path: "docs/a.md", line: 12 }],
      },
    },
    {
      id: "bin-trash",
      words: ["bin", "trash"],
      templates: { templatePairs: 2, docs: 2, examples: [] },
      history: null,
    },
  ],
  overLimit: 1,
};

const CLICK_SELECT_JSON = {
  id: "click-select",
  words: ["click", "select"],
  templates: {
    templatePairs: 3,
    docs: 4,
    examples: [
      { first: "Click the {UI} button.", second: "Select the {UI} button." },
    ],
  },
  history: {
    commits: 2,
    directions: [
      {
        from: "click",
        to: "select",
        swaps: 3,
        commits: 2,
        newestDate: "2026-01-01T12:00:00.000Z",
      },
    ],
    examples: [{ commit: COMMIT, file: "docs/a.md", line: 12 }],
  },
};

const BIN_TRASH_JSON = {
  id: "bin-trash",
  words: ["bin", "trash"],
  templates: { templatePairs: 2, docs: 2, examples: [] },
  history: null,
};

function save(repo: TestRepo, pending: unknown = PENDING): void {
  savePendingList(repo, JSON.stringify(pending));
}

function variantsFile(repo: TestRepo): string {
  return readFileSync(join(repo.dir, ".tulis", "variants.yaml"), "utf8");
}

function statsFile(repo: TestRepo): string {
  return readFileSync(join(repo.dir, ".git", "tulis", "stats.json"), "utf8");
}

/** The one object on stdout, with the time taken set to 0. */
function printed(run: Captured): unknown {
  expect(run.stdout().startsWith("{\n")).toBe(true);
  const parsed: unknown = JSON.parse(run.stdout());
  if (typeof parsed !== "object" || parsed === null) {
    throw new Error("expected an object");
  }
  return "elapsedMs" in parsed ? { ...parsed, elapsedMs: 0 } : parsed;
}

function result(
  command: string,
  fields: Readonly<Record<string, unknown>>,
  warnings: readonly string[] = [],
) {
  return {
    schemaVersion: 1,
    tulisVersion: readCliVersion(),
    command,
    elapsedMs: 0,
    warnings,
    ...fields,
  };
}

async function expectFailure(
  repo: TestRepo,
  args: readonly string[],
  code: string,
  message: string,
  notes: readonly string[] = [],
): Promise<void> {
  const text = capture(repo.dir);
  expect(await runCli(args, text.io)).toBe(2);
  expect(text.stderr()).toBe([message, ...notes, ""].join("\n"));
  const run = capture(repo.dir);
  expect(await runCli([...args, "--format", "json"], run.io)).toBe(2);
  expect(run.stderr()).toBe([...notes, message, ""].join("\n"));
  expect(printed(run)).toEqual({
    schemaVersion: 1,
    tulisVersion: readCliVersion(),
    command: `variants ${args[1] ?? ""}`,
    warnings: notes,
    error: { code, message },
  });
}

describe("tulis variants --format json", () => {
  it("lists every pair with all its evidence", async () => {
    const repo = await newRepo();
    save(repo);
    const run = capture(repo.dir);
    expect(await runCli(["variants", "--format", "json"], run.io)).toBe(0);
    expect(run.stderr()).toBe("");
    expect(printed(run)).toEqual(
      result("variants", {
        status: "found",
        overLimit: 1,
        pairs: [CLICK_SELECT_JSON, BIN_TRASH_JSON],
      }),
    );
  });

  it("says when there is nothing to suggest, or nothing was looked for", async () => {
    const repo = await newRepo();
    const before = capture(repo.dir);
    expect(await runCli(["variants", "--format", "json"], before.io)).toBe(0);
    expect(before.stderr()).toBe("");
    expect(printed(before)).toEqual(
      result("variants", { status: "not-looked", overLimit: null, pairs: [] }),
    );
    save(repo, { groups: [], overLimit: 0 });
    const after = capture(repo.dir);
    expect(await runCli(["variants", "--format", "json"], after.io)).toBe(0);
    expect(printed(after)).toEqual(
      result("variants", { status: "none", overLimit: 0, pairs: [] }),
    );
  });

  it("puts team file notes in warnings", async () => {
    const repo = await newRepo({
      ".tulis/config.yaml": "version: 1\nnope: 1\n",
    });
    const text = capture(repo.dir);
    expect(await runCli(["variants"], text.io)).toBe(0);
    const notes = text.stderr().split("\n").slice(0, -1);
    expect(notes).toHaveLength(1);
    const run = capture(repo.dir);
    expect(await runCli(["variants", "--format", "json"], run.io)).toBe(0);
    expect(run.stderr()).toBe("");
    expect(printed(run)).toEqual(
      result(
        "variants",
        { status: "not-looked", overLimit: null, pairs: [] },
        notes,
      ),
    );
  });

  it("gives hostile words, sentences and paths back as they are", async () => {
    const repo = await newRepo();
    const first = `Say "${ESC}[31m" ::error::x\n</script> ${BIDI}\\`;
    const path = `docs/${BIDI}"a".md`;
    save(repo, {
      groups: [
        {
          id: "quote-mark",
          words: ["</script>", 'say "hi"'],
          templates: {
            templatePairs: 2,
            docs: 2,
            examples: [{ first, second: "__proto__" }],
          },
          history: {
            directions: [
              {
                from: "</script>",
                to: 'say "hi"',
                swaps: 2,
                commits: 2,
                newestTime: 0,
              },
            ],
            commits: 2,
            examples: [{ commit: COMMIT, path, line: 1 }],
          },
        },
      ],
      overLimit: 0,
    });
    const run = capture(repo.dir);
    expect(await runCli(["variants", "--format", "json"], run.io)).toBe(0);
    expect(run.stdout()).not.toContain(ESC);
    expect(printed(run)).toEqual(
      result("variants", {
        status: "found",
        overLimit: 0,
        pairs: [
          {
            id: "quote-mark",
            words: ["</script>", 'say "hi"'],
            templates: {
              templatePairs: 2,
              docs: 2,
              examples: [{ first, second: "__proto__" }],
            },
            history: {
              commits: 2,
              directions: [
                {
                  from: "</script>",
                  to: 'say "hi"',
                  swaps: 2,
                  commits: 2,
                  newestDate: "1970-01-01T00:00:00.000Z",
                },
              ],
              examples: [{ commit: COMMIT, file: path, line: 1 }],
            },
          },
        ],
      }),
    );
  });

  it("gives null for a commit time no date can hold", () => {
    const fields = swapEvidenceFields({
      commits: 1,
      directions: [
        {
          from: "a",
          to: "b",
          swaps: 1,
          commits: 1,
          newestTime: Number.MAX_SAFE_INTEGER,
        },
      ],
      examples: [],
    });
    expect(fields.directions[0]?.newestDate).toBeNull();
  });
});

describe("tulis variants accept --format json", () => {
  it("reports the group and writes the same files as text mode", async () => {
    const textRepo = await newRepo();
    const jsonRepo = await newRepo();
    save(textRepo);
    save(jsonRepo);
    const text = capture(textRepo.dir);
    expect(await runCli(["variants", "accept", "click-select"], text.io)).toBe(
      0,
    );
    const run = capture(jsonRepo.dir);
    expect(
      await runCli(
        ["variants", "accept", "click-select", "--format", "json"],
        run.io,
      ),
    ).toBe(0);
    expect(run.stderr()).toBe("");
    expect(printed(run)).toEqual(
      result("variants accept", {
        status: "accepted",
        pair: CLICK_SELECT_JSON,
        group: {
          id: "click-select",
          kind: "synonym",
          variants: ["click", "select"],
          source: "discovered",
        },
        switchedOff: [],
        file: ".tulis/variants.yaml",
      }),
    );
    expect(variantsFile(jsonRepo)).toBe(variantsFile(textRepo));
    expect(statsFile(jsonRepo)).toBe(statsFile(textRepo));
  });

  it("names the built-in groups the new group switches off", async () => {
    const repo = await newRepo();
    save(repo, {
      groups: [
        {
          id: "log-in-enter",
          words: ["enter", "log in"],
          templates: { templatePairs: 2, docs: 2, examples: [] },
          history: null,
        },
      ],
      overLimit: 0,
    });
    // The pair shares one word with a shipped group, so that group gives way.
    const run = capture(repo.dir);
    expect(
      await runCli(
        ["variants", "accept", "log-in-enter", "--format=json"],
        run.io,
      ),
    ).toBe(0);
    expect(printed(run)).toMatchObject({
      status: "accepted",
      switchedOff: ["login"],
    });
  });

  it("fails with a code for each reason", async () => {
    const repo = await newRepo({
      ".tulis/variants.yaml":
        "version: 1\ngroups:\n  - id: click-select\n    enabled: false\n",
    });
    const notes = [
      'Note: .tulis/variants.yaml turns off "click-select", but there is no built-in group with that name.',
    ];
    await expectFailure(
      repo,
      ["variants", "accept", "click-select"],
      "no-suggestions-yet",
      "No word pairs yet. Run tulis index first.",
      notes,
    );
    await expectFailure(
      repo,
      ["variants", "reject", "click-select"],
      "no-suggestions-yet",
      "No word pairs yet. Run tulis index first.",
      notes,
    );
    save(repo);
    for (const action of ["accept", "reject"]) {
      await expectFailure(
        repo,
        ["variants", action, "a-b"],
        "unknown-pair",
        'No pair with the ID "a-b". See the list: tulis variants',
        notes,
      );
    }
    await expectFailure(
      repo,
      ["variants", "accept", "click-select"],
      "id-taken",
      'Not added: .tulis/variants.yaml already has the ID "click-select". Rename or remove that entry first.',
      notes,
    );
  });

  it("keeps the team file notes when the write throws", async () => {
    const repo = await newRepo({
      ".tulis/config.yaml": "version: 1\nnope: 1\n",
    });
    save(repo);
    forced.writeFails = true;
    const run = capture(repo.dir);
    expect(
      await runCli(
        ["variants", "accept", "click-select", "--format", "json"],
        run.io,
      ),
    ).toBe(2);
    const [note = "", message = ""] = run.stderr().split("\n");
    expect(note).toContain("nope");
    expect(printed(run)).toEqual({
      schemaVersion: 1,
      tulisVersion: readCliVersion(),
      command: "variants accept",
      warnings: [note],
      error: { code: "unexpected", message },
    });
  });

  it.skipIf(process.platform === "win32")(
    "fails with not-saved when the file can't be changed",
    async () => {
      const repo = await newRepo();
      const outside = join(repo.dir, "elsewhere.yaml");
      writeFileSync(outside, "version: 1\n");
      mkdirSync(join(repo.dir, ".tulis"));
      symlinkSync(outside, join(repo.dir, ".tulis", "variants.yaml"));
      save(repo);
      for (const action of ["accept", "reject"]) {
        await expectFailure(
          repo,
          ["variants", action, "click-select"],
          "not-saved",
          "Not saved: can't change .tulis/variants.yaml (The file is not a regular file).",
        );
      }
      expect(readFileSync(outside, "utf8")).toBe("version: 1\n");
    },
  );
});

describe("tulis variants reject --format json", () => {
  it("reports the pair and writes the same files as text mode", async () => {
    const textRepo = await newRepo();
    const jsonRepo = await newRepo();
    save(textRepo);
    save(jsonRepo);
    const text = capture(textRepo.dir);
    expect(await runCli(["variants", "reject", "click-select"], text.io)).toBe(
      0,
    );
    const run = capture(jsonRepo.dir);
    expect(
      await runCli(
        ["variants", "reject", "click-select", "--format", "json"],
        run.io,
      ),
    ).toBe(0);
    expect(run.stderr()).toBe("");
    expect(printed(run)).toEqual(
      result("variants reject", {
        status: "rejected",
        pair: CLICK_SELECT_JSON,
        file: ".tulis/variants.yaml",
      }),
    );
    expect(variantsFile(jsonRepo)).toBe(variantsFile(textRepo));
    expect(statsFile(jsonRepo)).toBe(statsFile(textRepo));
  });

  it("says already-rejected and records nothing", async () => {
    const repo = await newRepo();
    save(repo);
    forced.alreadyRejected = true;
    const run = capture(repo.dir);
    expect(
      await runCli(
        ["variants", "reject", "click-select", "--format", "json"],
        run.io,
      ),
    ).toBe(0);
    expect(printed(run)).toEqual(
      result("variants reject", {
        status: "already-rejected",
        pair: CLICK_SELECT_JSON,
        file: ".tulis/variants.yaml",
      }),
    );
    expect(() => statsFile(repo)).toThrow();
  });
});
