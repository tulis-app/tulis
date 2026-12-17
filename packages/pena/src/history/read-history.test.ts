import { createTestRepo, cloneTestRepo, type TestRepo } from "@tulis/testkit";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { createCacheKey } from "../cache/cache-key.js";
import { findCacheLocation } from "../cache/cache-location.js";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { readHistoryState, writeHistoryState } from "../cache/history-state.js";
import { openCache, type OpenCache } from "../cache/open-cache.js";
import { findGit, type GitExecutable } from "../git/find-git.js";
import { createGitRunner, type GitRunner } from "../git/git-runner.js";
import type { HistoryRead } from "./history-model.js";
import { readHistory, saveHistoryProgress } from "./read-history.js";

const T = 30_000;
const isMarkdown = (path: string): boolean => path.endsWith(".md");
const key = createCacheKey([]);

describe("readHistory", () => {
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

  interface Setup {
    readonly runner: GitRunner;
    readonly cache: OpenCache;
    readonly repo: TestRepo;
    readonly starts: string[];
  }

  /** A runner over the repo that records which git commands were started. */
  async function setup(repo: TestRepo): Promise<Setup> {
    const real = createGitRunner(git, repo.dir);
    const starts: string[] = [];
    const runner: GitRunner = {
      ...real,
      start: (command, args, options) => {
        starts.push(command);
        return real.start(command, args, options);
      },
    };
    const location = await findCacheLocation(runner);
    return { runner, cache: await openCache(location, key), repo, starts };
  }

  async function read(
    s: Setup,
    extra: { maxCommits?: number; maxBlobBytes?: number } = {},
  ): Promise<HistoryRead> {
    return await readHistory({
      runner: s.runner,
      cache: s.cache,
      prodCommit: (await s.repo.git(["rev-parse", "HEAD"])).trim(),
      isDoc: isMarkdown,
      maxCommits: 100,
      bulkCommitMaxFiles: 50,
      ...extra,
    });
  }

  async function threeCommits(repo: TestRepo): Promise<string[]> {
    const c1 = await repo.commit({
      message: "one",
      files: {
        "a.md": "Click Login to start.\n",
        "b.md": "Select the button.\n",
        "n.txt": "one\n",
        "d.md": "to be deleted\n",
      },
    });
    const c2 = await repo.commit({
      message: "two",
      files: {
        "a.md": "Click Log in to start.\n",
        "n.txt": "two\n",
        "new.md": "added later\n",
      },
    });
    const c3 = await repo.commit({
      message: "three",
      files: { "b.md": "Click the button.\n" },
      remove: ["d.md"],
    });
    return [c1, c2, c3];
  }

  it(
    "finds the word changes of edited docs, newest first",
    async () => {
      const repo = await newRepo();
      const [c1, c2, c3] = await threeCommits(repo);
      const result = await read(await setup(repo));
      expect(result.commits.map((c) => c.commit.id)).toEqual([c3, c2, c1]);
      expect(result.commits.map((c) => c.edits)).toEqual([
        [
          {
            path: "b.md",
            changes: [
              {
                before: "Select",
                after: "Click",
                line: 1,
                inCode: false,
                nextToPrevious: false,
              },
            ],
            dropped: 0,
          },
        ],
        [
          {
            path: "a.md",
            changes: [
              {
                before: "Login",
                after: "Log in",
                line: 1,
                inCode: false,
                nextToPrevious: false,
              },
            ],
            dropped: 0,
          },
        ],
        // The first commit adds every file: no edits. Neither do the added
        // doc, the deleted doc or the text file.
        [],
      ]);
      expect(result.commits.every((c) => c.skipped.length === 0)).toBe(true);
      expect(result).toMatchObject({
        startedAfter: undefined,
        restarted: false,
        reachedLimit: false,
        readUpTo: c3,
      });
    },
    T,
  );

  it(
    "never writes the resume point itself",
    async () => {
      const repo = await newRepo();
      await threeCommits(repo);
      const s = await setup(repo);
      await read(s);
      expect(await readHistoryState(s.cache)).toEqual({
        lastCommit: undefined,
      });
    },
    T,
  );

  it(
    "reads only newer commits after progress was saved, and nothing when there are none",
    async () => {
      const repo = await newRepo();
      const [, , c3] = await threeCommits(repo);
      const s = await setup(repo);
      await saveHistoryProgress(s.cache, await read(s));

      const c4 = await repo.commit({
        message: "four",
        files: { "a.md": "Click Log in to begin.\n" },
      });
      const c5 = await repo.commit({
        message: "five",
        files: { "b.md": "Press the button.\n" },
      });
      const second = await read(s);
      expect(second.commits.map((c) => c.commit.id)).toEqual([c5, c4]);
      expect(second).toMatchObject({
        startedAfter: c3,
        restarted: false,
        readUpTo: c5,
      });
      expect(second.commits[1]?.edits[0]?.changes).toEqual([
        {
          before: "start",
          after: "begin",
          line: 1,
          inCode: false,
          nextToPrevious: false,
        },
      ]);

      await saveHistoryProgress(s.cache, second);
      s.starts.length = 0;
      const third = await read(s);
      expect(third.commits).toEqual([]);
      expect(third.startedAfter).toBe(c5);
      expect(s.starts).toEqual([]);
    },
    T,
  );

  it(
    "starts over when the saved commit is not in the repo",
    async () => {
      const repo = await newRepo();
      await threeCommits(repo);
      const s = await setup(repo);
      await writeHistoryState(s.cache, { lastCommit: "b".repeat(40) });
      const result = await read(s);
      expect(result.restarted).toBe(true);
      expect(result.startedAfter).toBeUndefined();
      expect(result.commits).toHaveLength(3);
    },
    T,
  );

  it(
    "reads from the start, without a restart, when the file is missing or damaged",
    async () => {
      const repo = await newRepo();
      await threeCommits(repo);
      const s = await setup(repo);
      const missing = await read(s);
      expect(missing).toMatchObject({ restarted: false });
      expect(missing.commits).toHaveLength(3);

      writeFileSync(
        join(s.cache.location.gitCommonDir, "tulis", "cache", "history.json"),
        "{broken",
      );
      const damaged = await read(s);
      expect(damaged).toMatchObject({
        restarted: false,
        startedAfter: undefined,
      });
      expect(damaged.commits).toHaveLength(3);
    },
    T,
  );

  it(
    "counts a saved ID of the other length as missing",
    async () => {
      const repo = await newRepo();
      await threeCommits(repo);
      const s = await setup(repo);
      await writeHistoryState(s.cache, { lastCommit: "a".repeat(64) });
      const result = await read(s);
      expect(result).toMatchObject({
        restarted: false,
        startedAfter: undefined,
      });
      expect(result.commits).toHaveLength(3);
    },
    T,
  );

  it(
    "loses the resume point when the cache is rebuilt with a new key",
    async () => {
      const repo = await newRepo();
      await threeCommits(repo);
      const s = await setup(repo);
      await saveHistoryProgress(s.cache, await read(s));
      expect((await readHistoryState(s.cache)).lastCommit).toBeDefined();

      const newKey = { ...key, analysisVersion: key.analysisVersion + 1 };
      const rebuilt = await openCache(s.cache.location, newKey);
      expect(rebuilt.rebuilt).toBe(true);
      expect(await readHistoryState(rebuilt)).toEqual({
        lastCommit: undefined,
      });
      const again = await read({ ...s, cache: rebuilt });
      expect(again.commits).toHaveLength(3);
    },
    T,
  );

  it(
    "stops at maxCommits",
    async () => {
      const repo = await newRepo();
      const [, , c3] = await threeCommits(repo);
      const result = await read(await setup(repo), { maxCommits: 1 });
      expect(result.reachedLimit).toBe(true);
      expect(result.commits.map((c) => c.commit.id)).toEqual([c3]);
    },
    T,
  );

  it(
    "skips a doc whose copy is over the size limit",
    async () => {
      const repo = await newRepo();
      await repo.commit({ message: "one", files: { "a.md": "x".repeat(50) } });
      await repo.commit({ message: "two", files: { "a.md": "y".repeat(50) } });
      const result = await read(await setup(repo), { maxBlobBytes: 10 });
      expect(result.commits[0]?.skipped).toEqual([
        { path: "a.md", reason: "too-large" },
      ]);
      expect(result.commits[0]?.edits).toEqual([]);
    },
    T,
  );

  it(
    "skips a doc with a copy that is not text",
    async () => {
      const repo = await newRepo();
      await repo.commit({ message: "one", files: { "a.md": "plain text\n" } });
      await repo.commit({
        message: "two",
        files: { "a.md": Uint8Array.from([0x70, 0xff, 0xfe, 0x0a]) },
      });
      await repo.commit({
        message: "three",
        files: { "a.md": "other text\n" },
      });
      const result = await read(await setup(repo));
      // Both edits touch the bad copy: one as the new side, one as the old.
      expect(result.commits.map((c) => c.skipped)).toEqual([
        [{ path: "a.md", reason: "not-text" }],
        [{ path: "a.md", reason: "not-text" }],
        [],
      ]);
    },
    T,
  );

  it(
    "skips a doc rewritten past the line limit",
    async () => {
      const repo = await newRepo();
      const lines = (word: string): string =>
        Array.from({ length: 1000 }, (_, i) => `${word} ${String(i)}`).join(
          "\n",
        );
      await repo.commit({ message: "one", files: { "a.md": lines("old") } });
      await repo.commit({ message: "two", files: { "a.md": lines("new") } });
      const result = await read(await setup(repo));
      expect(result.commits[0]?.skipped).toEqual([
        { path: "a.md", reason: "too-different" },
      ]);
    },
    T,
  );

  it(
    "skips docs whose old copy is missing in a partial clone, and downloads nothing",
    async () => {
      const source = await newRepo();
      await source.commit({ message: "one", files: { "a.md": "one two\n" } });
      await source.commit({ message: "two", files: { "a.md": "one 2\n" } });
      await source.commit({ message: "three", files: { "a.md": "one 3\n" } });
      const clone = await cloneTestRepo(source, { partial: true });
      repos.push(clone);
      const countMissing = async (): Promise<number> =>
        (await clone.git(["rev-list", "--objects", "--all", "--missing=print"]))
          .split("\n")
          .filter((line) => line.startsWith("?")).length;
      const before = await countMissing();
      expect(before).toBeGreaterThan(0);

      const result = await read(await setup(clone));
      expect(result.commits).toHaveLength(3);
      // The newest edit compares the checked-out copy with an old, missing one.
      expect(result.commits.map((c) => c.skipped.map((s) => s.reason))).toEqual(
        [["missing"], ["missing"], []],
      );
      expect(await countMissing()).toBe(before);
    },
    T,
  );
});
