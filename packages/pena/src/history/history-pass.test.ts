import { existsSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { cloneTestRepo, createTestRepo, type TestRepo } from "@tulis/testkit";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { createCacheKey } from "../cache/cache-key.js";
import { findCacheLocation } from "../cache/cache-location.js";
import { readHistoryState } from "../cache/history-state.js";
import { openCache } from "../cache/open-cache.js";
import { DEFAULT_CONFIG } from "../config/config-defaults.js";
import type { TulisConfig } from "../config/config-types.js";
import type { VariantGroup } from "../config/variants-types.js";
import { findGit, type GitExecutable } from "../git/find-git.js";
import { GitCommandError, createGitRunner } from "../git/git-runner.js";
import type { GitRunner } from "../git/git-runner.js";
import { runHistoryPass } from "./history-pass.js";

const T = 30_000;
const GROUPS: readonly VariantGroup[] = [
  {
    id: "login",
    kind: "verb-noun",
    noun: "login",
    verb: "log in",
    source: "seed",
  },
];

const BASE = [
  "# Guide",
  "To login, open the page.",
  "Enter your name in the box.",
  "Wait for the page to load.",
  "Press the green button.",
  "",
].join("\n");

function config(patch: Partial<TulisConfig> = {}, max = 5000): TulisConfig {
  return {
    ...DEFAULT_CONFIG,
    ...patch,
    tuning: { ...DEFAULT_CONFIG.tuning, historyMaxCommits: max },
  };
}

describe("runHistoryPass on a real repo", () => {
  let git: GitExecutable;
  let repos: TestRepo[] = [];

  beforeAll(async () => {
    git = await findGit();
  });

  afterEach(() => {
    for (const repo of repos) {
      repo.cleanup();
    }
    repos = [];
  });

  async function newRepo(): Promise<TestRepo> {
    const repo = await createTestRepo({ branch: "main" });
    repos.push(repo);
    return repo;
  }

  /** Commits: doc, then a group swap, then a non-group swap. */
  async function build(repo: TestRepo): Promise<void> {
    await repo.commit({ message: "one", files: { "docs/a.md": BASE } });
    const two = BASE.replace("To login,", "To log in,");
    await repo.commit({ message: "two", files: { "docs/a.md": two } });
    await repo.commit({
      message: "three",
      files: { "docs/a.md": two.replace("green button", "blue switch") },
    });
  }

  async function head(repo: TestRepo): Promise<string> {
    return (await repo.git(["rev-parse", "HEAD"])).trim();
  }

  async function pass(
    repo: TestRepo,
    cfg: TulisConfig = config(),
    runner?: GitRunner,
  ): ReturnType<typeof runHistoryPass> {
    return await runHistoryPass({
      runner: runner ?? createGitRunner(git, repo.dir),
      config: cfg,
      groups: GROUPS,
      prodCommit: await head(repo),
    });
  }

  function stateFile(repo: TestRepo): string {
    return join(repo.dir, ".git", "tulis", "cache", "history.json");
  }

  async function stored(repo: TestRepo) {
    const runner = createGitRunner(git, repo.dir);
    const cache = await openCache(
      await findCacheLocation(runner),
      createCacheKey(GROUPS),
    );
    return await readHistoryState(cache);
  }

  it(
    "first pass reads the commits, stores state and counts the swaps",
    async () => {
      const repo = await newRepo();
      await build(repo);
      const result = await pass(repo);
      const state = await stored(repo);
      expect(result).toEqual({
        kind: "read",
        continued: false,
        commitsListed: 3,
        reachedLimit: false,
        groupSwaps: 1,
        otherPairs: 1,
        swaps: state?.swaps,
      });
      expect(state?.lastCommit).toBe(await head(repo));
      expect(state?.swaps.groups).toHaveLength(1);
      expect(state?.swaps.candidates).toHaveLength(1);
    },
    T,
  );

  it(
    "a second pass with no new commits changes nothing",
    async () => {
      const repo = await newRepo();
      await build(repo);
      await pass(repo);
      const before = readFileSync(stateFile(repo));
      const result = await pass(repo);
      expect(result).toMatchObject({
        kind: "read",
        continued: true,
        commitsListed: 0,
        groupSwaps: 0,
        otherPairs: 0,
      });
      // Nothing new was found, but the stored evidence is still returned.
      expect(result).toHaveProperty("swaps", (await stored(repo))?.swaps);
      expect(readFileSync(stateFile(repo)).equals(before)).toBe(true);
    },
    T,
  );

  it(
    "after new commits reads only those and stores the merge",
    async () => {
      const repo = await newRepo();
      await build(repo);
      await pass(repo);
      const first = await stored(repo);
      if (first === undefined) {
        throw new Error("no state");
      }
      const text = BASE.replace("To login,", "To log in,").replace(
        "green button",
        "blue switch",
      );
      await repo.commit({
        message: "four",
        files: { "docs/a.md": text.replace("log in,", "login,") },
      });
      await repo.commit({
        message: "five",
        files: {
          "docs/a.md": text
            .replace("log in,", "login,")
            .replace("blue switch", "red lever"),
        },
      });
      const result = await pass(repo);
      expect(result).toMatchObject({
        continued: true,
        commitsListed: 2,
        groupSwaps: 1,
        otherPairs: 1,
      });
      const second = await stored(repo);
      expect(result).toHaveProperty("swaps", second?.swaps);
      expect(second?.lastCommit).toBe(await head(repo));
      expect(first.swaps.groups[0]?.commits).toBe(1);
      expect(second?.swaps.groups[0]?.commits).toBe(2);
      expect(second?.swaps.groups[0]?.directions.map((d) => d.swaps)).toEqual([
        1, 1,
      ]);
      // A full read from scratch gives the same evidence as the merge.
      const merged = second?.swaps;
      rmSync(stateFile(repo));
      const again = await pass(repo);
      expect(again).toMatchObject({ continued: false, commitsListed: 5 });
      expect((await stored(repo))?.swaps).toEqual(merged);
    },
    T,
  );

  it(
    "starts over when the doc settings change",
    async () => {
      const repo = await newRepo();
      await build(repo);
      await pass(repo);
      const result = await pass(repo, config({ exclude: ["docs/b.md"] }));
      expect(result).toMatchObject({
        continued: false,
        commitsListed: 3,
        groupSwaps: 1,
      });
      const state = await stored(repo);
      expect(state?.swaps.groups[0]?.commits).toBe(1);
    },
    T,
  );

  it(
    "starts over when the stored point is no longer in the repo",
    async () => {
      const repo = await newRepo();
      await build(repo);
      await pass(repo);
      // Rewrite history so the stored commit is gone for good.
      await repo.git(["reset", "-q", "--hard", "HEAD~1"]);
      await repo.commit({
        message: "other",
        files: { "docs/a.md": BASE.replace("green button", "red lever") },
      });
      await repo.git(["reflog", "expire", "--expire=now", "--all"]);
      await repo.git(["gc", "-q", "--prune=now"]);
      const result = await pass(repo);
      expect(result).toMatchObject({ kind: "read", continued: false });
      const state = await stored(repo);
      expect(state?.lastCommit).toBe(await head(repo));
      // Replaced, not merged: the new history has two swapping commits
      // ("two" and "other"); merging with the old evidence would count 3.
      expect(state?.swaps.groups[0]?.commits).toBe(2);
    },
    T,
  );

  it(
    "counts a bulk commit as listed but leaves its edits out",
    async () => {
      const repo = await newRepo();
      await repo.commit({ message: "one", files: { "docs/a.md": BASE } });
      await repo.commit({
        message: "bulk",
        files: {
          "docs/a.md": BASE.replace("To login,", "To log in,"),
          "docs/b.md": BASE,
          "docs/c.md": BASE,
        },
      });
      const cfg = {
        ...config(),
        tuning: { ...config().tuning, bulkCommitMaxFiles: 2 },
      };
      const result = await pass(repo, cfg);
      expect(result).toMatchObject({
        kind: "read",
        commitsListed: 2,
        groupSwaps: 0,
      });
    },
    T,
  );

  it(
    "reports reachedLimit when the history is longer than the limit",
    async () => {
      const repo = await newRepo();
      await build(repo);
      const result = await pass(repo, config({}, 2));
      expect(result).toMatchObject({
        kind: "read",
        commitsListed: 2,
        reachedLimit: true,
      });
    },
    T,
  );

  it(
    "rejects on a bad prod commit and keeps the earlier state",
    async () => {
      const repo = await newRepo();
      await build(repo);
      await pass(repo);
      const before = readFileSync(stateFile(repo));
      await expect(
        runHistoryPass({
          runner: createGitRunner(git, repo.dir),
          config: config(),
          groups: GROUPS,
          prodCommit: "ab".repeat(20),
        }),
      ).rejects.toBeInstanceOf(GitCommandError);
      expect(readFileSync(stateFile(repo)).equals(before)).toBe(true);
    },
    T,
  );

  it(
    "rejects when the log step fails and keeps the earlier state",
    async () => {
      const repo = await newRepo();
      await build(repo);
      await pass(repo);
      const before = readFileSync(stateFile(repo));
      const real = createGitRunner(git, repo.dir);
      const failing: GitRunner = {
        ...real,
        repoDir: real.repoDir,
        run: real.run.bind(real),
        start: (command, args, options) => {
          if (command === "log") {
            throw new Error("log failed");
          }
          return real.start(command, args, options);
        },
      };
      await repo.commit({
        message: "four",
        files: { "docs/a.md": BASE.replace("page", "screen") },
      });
      await expect(pass(repo, config(), failing)).rejects.toThrow(
        "Could not start git log",
      );
      expect(readFileSync(stateFile(repo)).equals(before)).toBe(true);
    },
    T,
  );

  it(
    "skips a shallow clone and writes nothing",
    async () => {
      const source = await newRepo();
      await build(source);
      const clone = await cloneTestRepo(source, { depth: 1 });
      repos.push(clone);
      const result = await pass(clone);
      expect(result).toEqual({ kind: "skipped", reason: "shallow-clone" });
      expect(existsSync(stateFile(clone))).toBe(false);
    },
    T,
  );

  it(
    "skips a partial clone and writes nothing",
    async () => {
      const source = await newRepo();
      await build(source);
      const clone = await cloneTestRepo(source, { partial: true });
      repos.push(clone);
      const result = await pass(clone);
      expect(result).toEqual({ kind: "skipped", reason: "partial-clone" });
      expect(existsSync(stateFile(clone))).toBe(false);
    },
    T,
  );
});
