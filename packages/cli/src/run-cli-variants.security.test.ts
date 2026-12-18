import {
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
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
const folders: string[] = [];
afterEach(() => {
  for (const repo of repos.splice(0)) {
    repo.cleanup();
  }
  for (const folder of folders.splice(0)) {
    rmSync(folder, { recursive: true, force: true });
  }
});

const A = "ab".repeat(20);
const ESC = String.fromCodePoint(0x1b);
const BIDI = String.fromCodePoint(0x202e);

async function newRepo(): Promise<TestRepo> {
  const repo = await createTestRepo();
  repos.push(repo);
  await repo.commit({
    message: "docs",
    files: { "docs/a.md": "# A\n\nHello there.\n" },
    date: COMMIT_DATE,
  });
  return repo;
}

function outsideFolder(): string {
  const folder = mkdtempSync(join(tmpdir(), "tulis-outside-"));
  folders.push(folder);
  return folder;
}

const PAIR = JSON.stringify({
  groups: [
    {
      id: "click-select",
      words: ["click", "select"],
      templates: null,
      history: {
        directions: [
          { from: "click", to: "select", swaps: 2, commits: 2, newestTime: 5 },
        ],
        commits: 2,
        examples: [{ commit: A, path: "docs/a.md", line: 3 }],
      },
    },
  ],
  overLimit: 0,
});

function savePending(repo: TestRepo, text: string = PAIR): void {
  savePendingList(repo, text);
}

describe("a .tulis folder that is a link to outside the repo", () => {
  it.each(["accept", "reject"])(
    "refuses %s and changes nothing outside",
    async (command) => {
      const repo = await newRepo();
      const outside = outsideFolder();
      writeFileSync(join(outside, "variants.yaml"), "version: 1\n");
      symlinkSync(outside, join(repo.dir, ".tulis"), "junction");
      savePending(repo);

      // Control: a plain write through the link lands outside.
      writeFileSync(join(repo.dir, ".tulis", "planted.txt"), "x");
      expect(readdirSync(outside).sort()).toEqual([
        "planted.txt",
        "variants.yaml",
      ]);
      rmSync(join(outside, "planted.txt"));

      const run = capture(repo.dir);
      expect(await runCli(["variants", command, "click-select"], run.io)).toBe(
        2,
      );
      expect(run.stdout()).toBe("");
      // The read check stops it first; the writer's own check is behind it.
      expect(run.stderr()).toMatch(
        /^Tulis (can't use|couldn't change) \.tulis\/variants\.yaml/u,
      );
      expect(readdirSync(outside)).toEqual(["variants.yaml"]);
      expect(readFileSync(join(outside, "variants.yaml"), "utf8")).toBe(
        "version: 1\n",
      );
    },
  );
});

describe("an ID that looks like an option", () => {
  it("treats everything after -- as an ID", async () => {
    const repo = await newRepo();
    savePending(repo);
    const run = capture(repo.dir);
    expect(await runCli(["variants", "accept", "--", "--help"], run.io)).toBe(
      2,
    );
    expect(run.stdout()).toBe("");
    expect(run.stderr()).toBe(
      'There\'s no suggested word pair with the ID "--help". Run tulis variants to see the list.\n',
    );
  });

  it("gives a usage error for -x, without crashing", async () => {
    const repo = await newRepo();
    savePending(repo);
    const run = capture(repo.dir);
    expect(await runCli(["variants", "accept", "-x"], run.io)).toBe(2);
    expect(run.stdout()).toBe("");
    expect(run.stderr()).toBe(
      'Tulis doesn\'t know the option "-x". Run tulis variants accept --help to see the options.\n',
    );
  });

  it("prints an escape or bidi control in the ID safely", async () => {
    const repo = await newRepo();
    savePending(repo);
    const run = capture(repo.dir);
    expect(
      await runCli(
        ["variants", "reject", "--", `--${ESC}[31m${BIDI}x`],
        run.io,
      ),
    ).toBe(2);
    expect(run.stderr()).toContain("There's no suggested word pair");
    expect(run.stderr()).not.toContain(ESC);
    expect(run.stderr()).not.toContain(BIDI);
  });
});

describe("a very long or multi-line ID", () => {
  it("cuts a 10,000-character ID short", async () => {
    const repo = await newRepo();
    savePending(repo);
    const run = capture(repo.dir);
    expect(
      await runCli(["variants", "accept", "a".repeat(10_000)], run.io),
    ).toBe(2);
    expect(run.stderr().length).toBeLessThan(400);
    expect(run.stderr()).toContain("There's no suggested word pair");
    expect(run.stderr().endsWith("\n")).toBe(true);
  });

  it("keeps an ID with a newline on one line", async () => {
    const repo = await newRepo();
    savePending(repo);
    const run = capture(repo.dir);
    expect(
      await runCli(["variants", "accept", "first\nsecond\r\nthird"], run.io),
    ).toBe(2);
    expect(run.stderr().trimEnd().split("\n")).toHaveLength(1);
    expect(run.stderr()).not.toContain("\r");
    expect(run.stderr()).toContain("There's no suggested word pair");
  });
});

describe("a pending.json over its size cap", () => {
  const padding = " ".repeat(8 * 1024 * 1024 + 1);

  it("is read as no saved list, and the cache folder stays", async () => {
    const repo = await newRepo();
    // Control: the same text is a valid, empty list when it is small.
    savePending(repo, '{"groups":[],"overLimit":0}');
    const small = capture(repo.dir);
    expect(await runCli(["variants"], small.io)).toBe(0);
    expect(small.stdout()).toContain("no word pairs to suggest");

    savePending(repo, `{"groups":[],"overLimit":0}${padding}`);
    const run = capture(repo.dir);
    expect(await runCli(["variants"], run.io)).toBe(0);
    expect(run.stdout()).toBe(
      "Tulis hasn't looked for word pairs yet. Run tulis index first; it looks for them at the end.\n",
    );
    expect(existsSync(pendingListPath(repo))).toBe(true);
  });
});
