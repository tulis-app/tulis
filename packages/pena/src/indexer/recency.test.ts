import { tmpdir } from "node:os";
import { cloneTestRepo, createTestRepo, type TestRepo } from "@tulis/testkit";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { findGit, type GitExecutable } from "../git/find-git.js";
import { createGitRunner, type GitRunner } from "../git/git-runner.js";
import {
  DEFAULT_RECENCY_MAX_COMMITS,
  DEFAULT_RECENCY_TIME_LIMIT_MS,
  readDocWeights,
  recencyWeight,
} from "./recency.js";
import { MIN_RECENCY_WEIGHT } from "./recency-model.js";

const T = 30_000;
const HALF_LIFE = 730;
const DAY_SECONDS = 86_400;

/** A fixed commit date: day `n` after 1 January 2026. */
function when(day: number): Date {
  return new Date(Date.UTC(2026, 0, 1 + day));
}

/** A runner that fails the test when git is asked to run anything. */
async function runnerThatMustNotRun(): Promise<{
  runner: GitRunner;
  calls: () => number;
}> {
  const real = createGitRunner(await findGit(), tmpdir());
  let count = 0;
  const fail = (): never => {
    count += 1;
    throw new Error("git must not run");
  };
  const runner: GitRunner = { ...real, run: fail, start: fail };
  return { runner, calls: () => count };
}

describe("recencyWeight", () => {
  it("gives 1 for an age of 0 and for a negative age", () => {
    expect(recencyWeight(0, HALF_LIFE)).toBe(1);
    expect(recencyWeight(-5 * DAY_SECONDS, HALF_LIFE)).toBe(1);
  });

  it("halves the weight for each half-life", () => {
    expect(recencyWeight(HALF_LIFE * DAY_SECONDS, HALF_LIFE)).toBeCloseTo(0.5);
    expect(recencyWeight(2 * HALF_LIFE * DAY_SECONDS, HALF_LIFE)).toBeCloseTo(
      0.25,
    );
  });

  it("never goes below the least weight", () => {
    expect(recencyWeight(1e15, HALF_LIFE)).toBe(MIN_RECENCY_WEIGHT);
    expect(recencyWeight(Number.MAX_VALUE, 1)).toBe(MIN_RECENCY_WEIGHT);
  });

  it("throws for a bad half-life or a non-finite age", () => {
    for (const bad of [0, -1, 1.5, 36_501, Number.NaN, Infinity]) {
      expect(() => recencyWeight(10, bad)).toThrow(Error);
    }
    expect(recencyWeight(0, 1)).toBe(1);
    expect(recencyWeight(0, 36_500)).toBe(1);
    for (const bad of [Number.NaN, Infinity, -Infinity]) {
      expect(() => recencyWeight(bad, HALF_LIFE)).toThrow(Error);
    }
  });
});

describe("readDocWeights", () => {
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
    const repo = await createTestRepo();
    repos.push(repo);
    return repo;
  }

  async function head(repo: TestRepo): Promise<string> {
    return (await repo.git(["rev-parse", "HEAD"])).trim();
  }

  /** c.md changed on day 0, b.md on day 730, a.md on day 1460 (the prod commit). */
  async function threeAges(): Promise<TestRepo> {
    const repo = await newRepo();
    await repo.commit({
      message: "one",
      files: { "c.md": "c\n", "other.txt": "x\n" },
      date: when(0),
    });
    await repo.commit({
      message: "two",
      files: { "b.md": "b\n" },
      date: when(730),
    });
    await repo.commit({
      message: "three",
      files: { "a.md": "a\n" },
      date: when(1460),
    });
    return repo;
  }

  async function read(
    repo: TestRepo,
    paths: readonly string[],
    extra: { maxCommits?: number; shallow?: boolean } = {},
  ) {
    return await readDocWeights(createGitRunner(git, repo.dir), {
      prodCommit: await head(repo),
      paths: new Set(paths),
      halfLifeDays: HALF_LIFE,
      shallow: extra.shallow ?? false,
      timeLimitMs: 20_000,
      ...(extra.maxCommits === undefined
        ? {}
        : { maxCommits: extra.maxCommits }),
    });
  }

  it("exports the documented defaults", () => {
    expect(DEFAULT_RECENCY_TIME_LIMIT_MS).toBe(10_000);
    expect(DEFAULT_RECENCY_MAX_COMMITS).toBe(50_000);
  });

  it(
    "weights docs changed 0, 730 and 1,460 days before prod as 1, 0.5 and 0.25",
    async () => {
      const repo = await threeAges();
      const result = await read(repo, ["a.md", "b.md", "c.md"]);
      expect(result.recency).toEqual({
        kind: "weighted",
        halfLifeDays: HALF_LIFE,
        complete: true,
      });
      expect(result.weights.get("a.md")).toBeCloseTo(1);
      expect(result.weights.get("b.md")).toBeCloseTo(0.5);
      expect(result.weights.get("c.md")).toBeCloseTo(0.25);
      expect(result.weights.get("a.md")).toBeGreaterThan(
        result.weights.get("b.md") ?? 1,
      );
    },
    T,
  );

  it(
    "fills the map in sorted path order",
    async () => {
      const repo = await threeAges();
      const result = await read(repo, ["c.md", "a.md", "b.md"]);
      expect([...result.weights.keys()]).toEqual(["a.md", "b.md", "c.md"]);
    },
    T,
  );

  it(
    "keeps a doc's date when later commits touch other files",
    async () => {
      const repo = await threeAges();
      await repo.commit({
        message: "four",
        files: { "other.txt": "y\n" },
        date: when(2190),
      });
      // c.md last changed 2,190 days before prod (three half-lives of 730).
      const result = await read(repo, ["c.md"]);
      expect(result.weights.get("c.md")).toBeCloseTo(0.125);
    },
    T,
  );

  it(
    "measures age from the prod commit, not from newer commits or the clock",
    async () => {
      const repo = await threeAges();
      // The prod commit is the second one (day 730), so b.md has age 0 and
      // c.md has age 730 days, although a.md changed after it.
      const prodCommit = (await repo.git(["rev-parse", "HEAD~1"])).trim();
      const result = await readDocWeights(createGitRunner(git, repo.dir), {
        prodCommit,
        paths: new Set(["b.md", "c.md"]),
        halfLifeDays: HALF_LIFE,
        shallow: false,
        timeLimitMs: 20_000,
      });
      expect(result.weights.get("b.md")).toBeCloseTo(1);
      expect(result.weights.get("c.md")).toBeCloseTo(0.5);
    },
    T,
  );

  it("answers equal 'shallow-clone' without running git", async () => {
    const { runner, calls } = await runnerThatMustNotRun();
    const result = await readDocWeights(runner, {
      prodCommit: "a".repeat(40),
      paths: new Set(["a.md"]),
      halfLifeDays: HALF_LIFE,
      shallow: true,
    });
    expect(result).toEqual({
      recency: { kind: "equal", reason: "shallow-clone" },
      weights: new Map(),
    });
    expect(calls()).toBe(0);
  });

  it(
    "answers equal 'shallow-clone' for a real depth-1 clone",
    async () => {
      const source = await threeAges();
      repos.push(source);
      const clone = await cloneTestRepo(source, { depth: 1 });
      repos.push(clone);
      const result = await read(clone, ["a.md", "b.md"], { shallow: true });
      expect(result.recency).toEqual({
        kind: "equal",
        reason: "shallow-clone",
      });
      expect(result.weights.size).toBe(0);
    },
    T,
  );

  it(
    "answers equal 'no-history' for a one-commit repo",
    async () => {
      const repo = await newRepo();
      await repo.commit({
        message: "one",
        files: { "a.md": "a\n" },
        date: when(0),
      });
      const result = await read(repo, ["a.md"]);
      expect(result).toEqual({
        recency: { kind: "equal", reason: "no-history" },
        weights: new Map(),
      });
    },
    T,
  );

  it(
    "gives a doc with no date of its own the oldest date found when the commit limit stops the read",
    async () => {
      const repo = await threeAges();
      // Only the newest commit is read: c.md has no date, so it gets the
      // oldest date found (a.md's), which is the prod commit's own date.
      const one = await read(repo, ["a.md", "c.md"], { maxCommits: 1 });
      expect(one.recency).toEqual({
        kind: "weighted",
        halfLifeDays: HALF_LIFE,
        complete: false,
      });
      expect(one.weights.get("c.md")).toBeCloseTo(1);

      // Two commits are read: c.md gets b.md's date, 730 days before prod.
      const two = await read(repo, ["a.md", "b.md", "c.md"], { maxCommits: 2 });
      expect(two.recency).toMatchObject({ complete: false });
      expect(two.weights.get("b.md")).toBeCloseTo(0.5);
      expect(two.weights.get("c.md")).toBeCloseTo(0.5);
    },
    T,
  );

  it(
    "marks the result incomplete when a path never appears in the history",
    async () => {
      const repo = await threeAges();
      const result = await read(repo, ["a.md", "missing.md"]);
      expect(result.recency).toMatchObject({
        kind: "weighted",
        complete: false,
      });
      expect(result.weights.get("missing.md")).toBeCloseTo(1);
    },
    T,
  );

  it(
    "answers equal 'unavailable' when a limited read found no dates at all",
    async () => {
      const repo = await newRepo();
      await repo.commit({
        message: "one",
        files: { "a.md": "a\n" },
        date: when(0),
      });
      await repo.commit({
        message: "two",
        files: { "other.txt": "x\n" },
        date: when(10),
      });
      // Only the newest commit is read and it touches no doc, so the read
      // stopped early with nothing found. That is not the same as no history.
      const result = await read(repo, ["a.md"], { maxCommits: 1 });
      expect(result).toEqual({
        recency: { kind: "equal", reason: "unavailable" },
        weights: new Map(),
      });
    },
    T,
  );

  it(
    "answers equal 'unavailable' when git fails after the prod commit's date was read",
    async () => {
      const repo = await threeAges();
      const real = createGitRunner(git, repo.dir);
      const runner: GitRunner = {
        ...real,
        start: () => {
          throw new Error("git cannot start");
        },
      };
      const result = await readDocWeights(runner, {
        prodCommit: await head(repo),
        paths: new Set(["a.md", "c.md"]),
        halfLifeDays: HALF_LIFE,
        shallow: false,
        timeLimitMs: 20_000,
      });
      expect(result).toEqual({
        recency: { kind: "equal", reason: "unavailable" },
        weights: new Map(),
      });
    },
    T,
  );

  it("answers weighted and complete for empty paths without running git", async () => {
    const { runner, calls } = await runnerThatMustNotRun();
    const result = await readDocWeights(runner, {
      prodCommit: "a".repeat(40),
      paths: new Set(),
      halfLifeDays: HALF_LIFE,
      shallow: false,
    });
    expect(result).toEqual({
      recency: { kind: "weighted", halfLifeDays: HALF_LIFE, complete: true },
      weights: new Map(),
    });
    expect(calls()).toBe(0);
  });

  it(
    "answers equal 'unavailable' for a prod commit that is not in the repo",
    async () => {
      const repo = await threeAges();
      const result = await readDocWeights(createGitRunner(git, repo.dir), {
        prodCommit: "e".repeat(40),
        paths: new Set(["a.md"]),
        halfLifeDays: HALF_LIFE,
        shallow: false,
        timeLimitMs: 20_000,
      });
      expect(result).toEqual({
        recency: { kind: "equal", reason: "unavailable" },
        weights: new Map(),
      });
    },
    T,
  );

  it("rejects bad options with Error before git runs", async () => {
    const { runner, calls } = await runnerThatMustNotRun();
    const good = {
      prodCommit: "a".repeat(40),
      paths: new Set(["a.md"]),
      halfLifeDays: HALF_LIFE,
      shallow: true,
    };
    for (const bad of [
      { prodCommit: "HEAD" },
      { halfLifeDays: 0 },
      { halfLifeDays: 36_501 },
      { halfLifeDays: 1.5 },
      { timeLimitMs: 0 },
      { timeLimitMs: 1.5 },
      { maxCommits: 0 },
      { maxCommits: Number.NaN },
    ]) {
      await expect(readDocWeights(runner, { ...good, ...bad })).rejects.toThrow(
        Error,
      );
    }
    expect(calls()).toBe(0);
  });
});
