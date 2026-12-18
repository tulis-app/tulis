import { tmpdir } from "node:os";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { createTestRepo, type TestRepo } from "@tulis/testkit";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { findGit, type GitExecutable } from "../git/find-git.js";
import { createGitRunner, type GitRunner } from "../git/git-runner.js";
import { readDocWeights } from "./recency.js";

const T = 30_000;
const HALF_LIFE = 730;

function when(day: number): Date {
  return new Date(Date.UTC(2026, 0, 1 + day));
}

describe("readDocWeights security", () => {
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

  it(
    "gives real weights to a path that looks like a git option and never runs it as one",
    async () => {
      const repo = await newRepo();
      const option = "--output=x.md";
      const spaced = `my guide ${String.fromCodePoint(0xe9)}t${String.fromCodePoint(0xe9)} ${String.fromCodePoint(0x65e5)}.md`;
      await repo.commit({
        message: "one",
        files: { [option]: "a\n", [spaced]: "b\n", "z.md": "z\n" },
        date: when(0),
      });
      await repo.commit({
        message: "two",
        files: { "z.md": "z2\n" },
        date: when(730),
      });
      // The option-like and spaced files were last changed 730 days before prod.
      const result = await readDocWeights(createGitRunner(git, repo.dir), {
        prodCommit: await head(repo),
        paths: new Set([option, spaced, "z.md"]),
        halfLifeDays: HALF_LIFE,
        shallow: false,
        timeLimitMs: 20_000,
      });
      expect(result.recency).toEqual({
        kind: "weighted",
        halfLifeDays: HALF_LIFE,
        complete: true,
      });
      expect(result.weights.get(option)).toBeCloseTo(0.5);
      expect(result.weights.get(spaced)).toBeCloseTo(0.5);
      expect(result.weights.get("z.md")).toBeCloseTo(1);
      // The path was never given to git as an option: no x.md was written.
      expect(existsSync(join(repo.dir, "x.md"))).toBe(false);
    },
    T,
  );

  it(
    "control: plain git does treat that text as an option when it is passed as an argument",
    async () => {
      const repo = await newRepo();
      await repo.commit({ message: "one", files: { "a.md": "a\n" } });
      expect(existsSync(join(repo.dir, "x.md"))).toBe(false);
      await repo.git(["log", "--output=x.md"]);
      expect(existsSync(join(repo.dir, "x.md"))).toBe(true);
    },
    T,
  );

  it("rejects a prod commit that is not a full object ID before git runs", async () => {
    let calls = 0;
    const count = (): never => {
      calls += 1;
      throw new Error("git must not run");
    };
    const runner: GitRunner = {
      ...createGitRunner(git, tmpdir()),
      run: count,
      start: count,
    };
    for (const prodCommit of ["HEAD", "--all", "a".repeat(39), ""]) {
      await expect(
        readDocWeights(runner, {
          prodCommit,
          paths: new Set(["a.md"]),
          halfLifeDays: HALF_LIFE,
          shallow: false,
        }),
      ).rejects.toThrow(Error);
    }
    expect(calls).toBe(0);
  });
});
