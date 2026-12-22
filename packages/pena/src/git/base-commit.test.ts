import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { createTestRepo, type TestRepo } from "@tulis/testkit";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { BaseCommitError, resolveBaseCommit } from "./base-commit.js";
import { findGit, type GitExecutable } from "./find-git.js";
import {
  createGitRunner,
  GitCommandError,
  type GitRunner,
} from "./git-runner.js";

const T = 30_000;
const NUL = String.fromCodePoint(0);
const ESC = String.fromCodePoint(0x1b);
const DEL = String.fromCodePoint(0x7f);

let git: GitExecutable;
const repos: TestRepo[] = [];

beforeAll(async () => {
  git = await findGit();
});

afterEach(() => {
  for (const repo of repos.splice(0)) {
    repo.cleanup();
  }
});

async function twoCommits(): Promise<{
  repo: TestRepo;
  runner: GitRunner;
  first: string;
  second: string;
}> {
  const repo = await createTestRepo();
  repos.push(repo);
  const first = await repo.commit({ message: "1", files: { "a.md": "a\n" } });
  const second = await repo.commit({ message: "2", files: { "a.md": "b\n" } });
  return { repo, runner: createGitRunner(git, repo.dir), first, second };
}

/** A runner that records every git call and fails it. */
function spyRunner(calls: unknown[]): GitRunner {
  return {
    git,
    repoDir: process.cwd(),
    run: (command, args) => {
      calls.push([command, ...args]);
      return Promise.reject(new Error("git was called"));
    },
    start: () => {
      throw new Error("git was started");
    },
  };
}

describe("resolveBaseCommit", () => {
  it(
    "resolves a full ID, a short ID, HEAD, branches, full refs and tags",
    async () => {
      const { repo, runner, first, second } = await twoCommits();
      await repo.createBranch("old", first);
      await repo.git(["update-ref", "refs/remotes/origin/main", first]);
      await repo.git(["tag", "v1", first]);
      await repo.git(["tag", "-a", "v2", "-m", "release", first]);
      for (const typed of [
        first,
        first.slice(0, 8),
        "old",
        "origin/main",
        "refs/heads/old",
        "v1",
        "v2",
      ]) {
        expect(await resolveBaseCommit(runner, typed), typed).toBe(first);
      }
      expect(await resolveBaseCommit(runner, "HEAD")).toBe(second);
    },
    T,
  );

  it(
    "says not-found for a missing name, a blob and a tree",
    async () => {
      const { repo, runner } = await twoCommits();
      const blob = (await repo.git(["rev-parse", "HEAD:a.md"])).trim();
      const tree = (await repo.git(["rev-parse", "HEAD^{tree}"])).trim();
      for (const typed of ["nope", "abcdef12", "0".repeat(40), blob, tree]) {
        await expect(
          resolveBaseCommit(runner, typed),
          typed,
        ).rejects.toMatchObject({
          name: "BaseCommitError",
          typed,
          reason: "not-found",
        });
      }
    },
    T,
  );

  it(
    "says not-found for a short ID that two commits share",
    async () => {
      const { repo, runner } = await twoCommits();
      const ids: string[] = [];
      // Commits with these two dates both get an ID that starts with 84a6.
      for (const seconds of ["191", "405"]) {
        const who = `A <a@example.com> ${seconds} +0000`;
        writeFileSync(
          join(repo.dir, "commit.txt"),
          `tree 4b825dc642cb6eb9a060e54bf8d69288fbee4904\nauthor ${who}\ncommitter ${who}\n\nsame start\n`,
        );
        const args = ["-t", "commit", "-w", "--literally", "commit.txt"];
        ids.push((await repo.git(["hash-object", ...args])).trim());
      }
      expect(ids.map((id) => id.slice(0, 5))).toEqual(["84a63", "84a67"]);
      for (const id of ids) {
        expect(await resolveBaseCommit(runner, id.slice(0, 5))).toBe(id);
      }
      await expect(resolveBaseCommit(runner, "84a6")).rejects.toMatchObject({
        typed: "84a6",
        reason: "not-found",
      });
    },
    T,
  );

  it("refuses a bad name without running git", async () => {
    const calls: unknown[] = [];
    const runner = spyRunner(calls);
    for (const typed of [
      "",
      "--output=x",
      "-x",
      "a..b",
      "a...b",
      "a:b",
      ":/fix",
      "x^{tree}",
      "HEAD^",
      "HEAD~1",
      "@",
      "@{-1}",
      "main@{1}",
      "a b",
      `a${NUL}b`,
      `a${ESC}b`,
      `a${DEL}`,
      "a\nb",
    ]) {
      await expect(
        resolveBaseCommit(runner, typed),
        JSON.stringify(typed),
      ).rejects.toMatchObject({ typed, reason: "bad-name" });
    }
    expect(calls).toEqual([]);
    expect(new BaseCommitError(`a${ESC}\nb`, "bad-name").message).not.toMatch(
      new RegExp(`[${ESC}\n]`),
    );
  });

  it("gives git the name with ^{commit} added", async () => {
    const calls: unknown[] = [];
    await expect(
      resolveBaseCommit(spyRunner(calls), "origin/main"),
    ).rejects.toThrow("git was called");
    expect(calls).toEqual([
      ["rev-parse", "-q", "--verify", "origin/main^{commit}"],
    ]);
  });

  it("passes other git failures through", async () => {
    const failure = new GitCommandError("rev-parse", "exit", "broken", {
      exitCode: 128,
    });
    const runner: GitRunner = {
      ...spyRunner([]),
      run: () => Promise.reject(failure),
    };
    await expect(resolveBaseCommit(runner, "main")).rejects.toBe(failure);
    expect(failure).not.toBeInstanceOf(BaseCommitError);
  });
});
