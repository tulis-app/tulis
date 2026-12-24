import {
  createTestRepo,
  cloneTestRepo,
  type TestRepo,
  isGitAtLeast,
} from "@tulis/testkit";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { findCacheLocation } from "../cache/cache-location.js";
import { findGit, type GitExecutable } from "../git/find-git.js";
import {
  createGitRunner,
  type GitRunner,
  GitCommandError,
} from "../git/git-runner.js";
import type { HistoryRead } from "./history-model.js";
import { readHistory } from "./read-history.js";

const T = 30_000;
const isMarkdown = (path: string): boolean => path.endsWith(".md");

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
    readonly gitCommonDir: string;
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
    return { runner, gitCommonDir: location.gitCommonDir, repo, starts };
  }

  async function read(
    s: Setup,
    extra: {
      maxCommits?: number;
      maxBlobBytes?: number;
      sinceCommit?: string;
    } = {},
  ): Promise<HistoryRead> {
    return await readHistory({
      runner: s.runner,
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
                inMarkup: false,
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
                inMarkup: false,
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
    "reads and writes nothing in the cache folder",
    async () => {
      const repo = await newRepo();
      await threeCommits(repo);
      const s = await setup(repo);
      await read(s);
      expect(existsSync(join(s.gitCommonDir, "tulis"))).toBe(false);
    },
    T,
  );

  it(
    "reads only newer commits after progress was saved, and nothing when there are none",
    async () => {
      const repo = await newRepo();
      const [, , c3] = await threeCommits(repo);
      const s = await setup(repo);
      const first = await read(s);

      const c4 = await repo.commit({
        message: "four",
        files: { "a.md": "Click Log in to begin.\n" },
      });
      const c5 = await repo.commit({
        message: "five",
        files: { "b.md": "Press the button.\n" },
      });
      const second = await read(s, { sinceCommit: first.readUpTo });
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
          inMarkup: false,
          nextToPrevious: false,
        },
      ]);

      s.starts.length = 0;
      const third = await read(s, { sinceCommit: second.readUpTo });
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
      const result = await read(s, { sinceCommit: "b".repeat(40) });
      expect(result.restarted).toBe(true);
      expect(result.startedAfter).toBeUndefined();
      expect(result.commits).toHaveLength(3);
    },
    T,
  );

  it(
    "reads from the start, without a restart, when there is no sinceCommit",
    async () => {
      const repo = await newRepo();
      await threeCommits(repo);
      const missing = await read(await setup(repo));
      expect(missing).toMatchObject({
        restarted: false,
        startedAfter: undefined,
      });
      expect(missing.commits).toHaveLength(3);
    },
    T,
  );

  it(
    "counts a saved ID of the other length as missing",
    async () => {
      const repo = await newRepo();
      await threeCommits(repo);
      const s = await setup(repo);
      const result = await read(s, { sinceCommit: "a".repeat(64) });
      expect(result).toMatchObject({
        restarted: false,
        startedAfter: undefined,
      });
      expect(result.commits).toHaveLength(3);
    },
    T,
  );

  it(
    "rejects a malformed sinceCommit before git starts",
    async () => {
      const repo = await newRepo();
      await threeCommits(repo);
      const s = await setup(repo);
      for (const bad of [
        "",
        "nope",
        "--all",
        "AA".repeat(20),
        `${"a".repeat(40)}\n`,
      ]) {
        await expect(read(s, { sinceCommit: bad })).rejects.toThrow(Error);
      }
      expect(s.starts).toEqual([]);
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

      const ready = await setup(clone);
      // git 2.45 and later can be told not to download. Some older versions try
      // to download file contents before comparing, which Tulis blocks. Then
      // the read fails, never giving part of it.
      try {
        const result = await read(ready);
        expect(result.commits).toHaveLength(3);
        // The newest edit compares the checked-out copy with an old, missing
        // one.
        expect(
          result.commits.map((c) => c.skipped.map((s) => s.reason)),
        ).toEqual([["missing"], ["missing"], []]);
      } catch (error) {
        if (isGitAtLeast(2, 45) || !(error instanceof GitCommandError)) {
          throw error;
        }
        expect(error).toMatchObject({ failure: "exit", exitCode: 128 });
      }
      expect(await countMissing()).toBe(before);
    },
    T,
  );
});
