import { createTestRepo, type TestRepo } from "@tulis/testkit";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { DEFAULT_CONFIG } from "../config/config-defaults.js";
import type { TulisConfig } from "../config/config-types.js";
import { findGit, type GitExecutable } from "../git/find-git.js";
import { createGitRunner, type GitRunner } from "../git/git-runner.js";
import { NoProdRefError } from "../git/prod-ref.js";
import { collectRepoSpellings } from "./collect-repo-spellings.js";
import type { CollectedRepo, ExampleRef } from "./discovery-types.js";
import { readExampleLines } from "./example-lines.js";

// Each test counts a real repo through worker threads, which take about a
// second to load (several on slow CI), so each gets 60 seconds.
const T = 60_000;

const CONFIG: TulisConfig = {
  ...DEFAULT_CONFIG,
  include: ["docs/**/*.md", "docs/**/*.mdx"],
};

const FILES: Readonly<Record<string, string>> = {
  "docs/a/one.md": "Set up the tool.\n\nThe  setup\tworks.\r\n",
  "docs/a/two.md": "The setup again.\n",
  "docs/b/three.md": "# Title\n\nUse the setup here.\n",
};

let git: GitExecutable;
let repos: TestRepo[] = [];

beforeAll(async () => {
  git = await findGit();
});

afterEach(() => {
  for (const repo of repos) repo.cleanup();
  repos = [];
});

async function makeRepo(
  files: Readonly<Record<string, string>> = FILES,
): Promise<{ repo: TestRepo; runner: GitRunner; commit: string }> {
  const repo = await createTestRepo();
  repos.push(repo);
  const commit = await repo.commit({ message: "docs", files });
  return { repo, runner: createGitRunner(git, repo.dir), commit };
}

describe("collectRepoSpellings", () => {
  it("counts three docs in two folders", { timeout: T }, async () => {
    const { runner, commit } = await makeRepo();
    const result = await collectRepoSpellings({
      runner,
      config: CONFIG,
      repo: "docs",
    });
    expect(result.repo).toBe("docs");
    expect(result.prodCommit).toBe(commit);
    expect(result.docsListed).toBe(3);
    expect(result.docsCounted).toBe(3);
    expect(result.truncated).toBe(false);
    expect(result.skipped.size).toBe(0);
    const setup = result.spellings.get("setup");
    expect(setup).toMatchObject({ uses: 3, docs: 3 });
    expect(result.spellings.get("set up")).toMatchObject({ uses: 1, docs: 1 });
    expect(result.spellings.get("the setup")).toMatchObject({
      uses: 3,
      docs: 3,
    });
    // One example per folder: a/one.md (line 3) and b/three.md (line 3).
    expect(setup?.examples.map((e) => [e.path, e.line])).toEqual([
      ["docs/a/one.md", 3],
      ["docs/b/three.md", 3],
    ]);
    const refs: readonly ExampleRef[] = setup?.examples ?? [];
    const lines = await readExampleLines(runner, refs, CONFIG.maxFileSize);
    expect([...lines.values()]).toEqual([
      "The setup works.",
      "Use the setup here.",
    ]);
  });

  it(
    "counts a large doc as too-large and a bad doc with its reason",
    { timeout: T },
    async () => {
      const { runner } = await makeRepo({
        "docs/big.md": "Setup. ".repeat(100),
        "docs/bad.mdx": "<div",
        "docs/ok.md": "The setup works.\n",
      });
      const result = await collectRepoSpellings({
        runner,
        config: { ...CONFIG, maxFileSize: 200 },
        repo: "docs",
      });
      expect(result.docsListed).toBe(3);
      expect(result.docsCounted).toBe(1);
      expect([...result.skipped]).toEqual([
        ["invalid-mdx", 1],
        ["too-large", 1],
      ]);
      expect(result.spellings.get("setup")).toMatchObject({ uses: 1, docs: 1 });
    },
  );

  it(
    "gives the same result with one worker and three",
    { timeout: T },
    async () => {
      // The big doc comes first in listing order but finishes last, so adding
      // results in completion order would put the later folders first.
      const files: Record<string, string> = {
        "docs/a/big.md": "The setup works. ".repeat(4000),
      };
      for (const folder of ["b", "c", "d", "e"]) {
        files[`docs/${folder}/small.md`] = `The setup in ${folder}.\n`;
      }
      const { runner } = await makeRepo(files);
      const run = (workers: number): Promise<CollectedRepo> =>
        collectRepoSpellings({ runner, config: CONFIG, repo: "r", workers });
      const one = await run(1);
      const three = await run(3);
      expect([...three.spellings]).toEqual([...one.spellings]);
      expect(three.skipped).toEqual(one.skipped);
      expect(three.docsCounted).toBe(5);
      expect(three.docsListed).toBe(one.docsListed);
      expect(three.prodCommit).toBe(one.prodCommit);
      expect(one.spellings.get("setup")?.examples.map((e) => e.path)).toEqual([
        "docs/a/big.md",
        "docs/b/small.md",
        "docs/c/small.md",
      ]);
    },
  );

  it(
    "reports progress from 0 to the total, never down",
    { timeout: T },
    async () => {
      const { runner } = await makeRepo();
      const calls: [number, number][] = [];
      await collectRepoSpellings({
        runner,
        config: CONFIG,
        repo: "docs",
        workers: 2,
        onProgress: (progress) => calls.push([progress.done, progress.total]),
      });
      expect(calls[0]).toEqual([0, 3]);
      expect(calls[calls.length - 1]).toEqual([3, 3]);
      expect(calls).toHaveLength(4);
      for (let i = 1; i < calls.length; i += 1) {
        expect(calls[i]?.[0]).toBeGreaterThanOrEqual(calls[i - 1]?.[0] ?? 0);
      }
    },
  );

  it.each([0, 17, 1.5, Number.NaN])(
    "rejects workers %s before running git",
    async (workers) => {
      const { runner } = await makeRepo();
      let calls = 0;
      const counting: GitRunner = {
        ...runner,
        run: (command, args, options) => {
          calls += 1;
          return runner.run(command, args, options);
        },
        start: (command, args, options) => {
          calls += 1;
          return runner.start(command, args, options);
        },
      };
      await expect(
        collectRepoSpellings({
          runner: counting,
          config: CONFIG,
          repo: "docs",
          workers,
        }),
      ).rejects.toThrow("The workers option must be a whole number");
      expect(calls).toBe(0);
    },
  );

  it("rejects with NoProdRefError when there is no prod branch", async () => {
    const { runner } = await makeRepo();
    await expect(
      collectRepoSpellings({
        runner,
        config: { ...CONFIG, prodBranch: "nope" },
        repo: "docs",
      }),
    ).rejects.toBeInstanceOf(NoProdRefError);
  });
});
