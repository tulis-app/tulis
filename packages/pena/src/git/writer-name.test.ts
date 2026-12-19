import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createTestRepo, type TestRepo } from "@tulis/testkit";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { findGit, type GitExecutable } from "./find-git.js";
import { GitCommandError, createGitRunner } from "./git-runner.js";
import type { GitRunner } from "./git-runner.js";
import { readGitUserName } from "./writer-name.js";

const TIMEOUT = 30_000;
let git: GitExecutable;
const repos: TestRepo[] = [];
const folders: string[] = [];

beforeAll(async () => {
  git = await findGit();
});

afterEach(() => {
  for (const repo of repos.splice(0)) repo.cleanup();
  for (const folder of folders.splice(0)) {
    rmSync(folder, { recursive: true, force: true });
  }
});

/** A runner whose HOME holds no git config, so only the repo's own config counts. */
async function newRunner(): Promise<{ runner: GitRunner; repo: TestRepo }> {
  const repo = await createTestRepo();
  repos.push(repo);
  const home = mkdtempSync(join(tmpdir(), "tulis-home-"));
  folders.push(home);
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    HOME: home,
    USERPROFILE: home,
    XDG_CONFIG_HOME: home,
  };
  return { runner: createGitRunner(git, repo.dir, env), repo };
}

describe("readGitUserName", () => {
  it(
    "reads the name from the repo's local config",
    { timeout: TIMEOUT },
    async () => {
      const { runner, repo } = await newRunner();
      await repo.git(["config", "user.name", "Ada Writer"]);
      expect(await readGitUserName(runner)).toBe("Ada Writer");
    },
  );

  it("gives undefined when no name is set", { timeout: TIMEOUT }, async () => {
    const { runner } = await newRunner();
    expect(await readGitUserName(runner)).toBeUndefined();
  });

  it(
    "gives a name with spaces and accents back exactly",
    { timeout: TIMEOUT },
    async () => {
      const { runner, repo } = await newRunner();
      const name = `  Jos${String.fromCodePoint(0xe9)}  N${String.fromCodePoint(0xfa)}${String.fromCodePoint(0xf1)}ez Jr. `;
      await repo.git(["config", "user.name", name]);
      const result = await readGitUserName(runner);
      expect(result).toBe(name);
      expect(result?.includes("\0")).toBe(false);
    },
  );

  it(
    "gives an empty string for an empty name, without a NUL",
    { timeout: TIMEOUT },
    async () => {
      const { runner, repo } = await newRunner();
      await repo.git(["config", "user.name", ""]);
      expect(await readGitUserName(runner)).toBe("");
    },
  );

  it("strips exactly one trailing NUL", async () => {
    const runner = fakeRunner(() => Promise.resolve("Ada\0\0"));
    expect(await readGitUserName(runner)).toBe("Ada\0");
  });

  it("rejects on any git failure other than not found", async () => {
    const failure = new GitCommandError("config", "exit", "failed", {
      exitCode: 128,
    });
    const runner = fakeRunner(() => Promise.reject(failure));
    await expect(readGitUserName(runner)).rejects.toBe(failure);
    const timeout = new GitCommandError("config", "timeout", "slow");
    await expect(
      readGitUserName(fakeRunner(() => Promise.reject(timeout))),
    ).rejects.toBe(timeout);
  });

  it("treats exit 1 as not set", async () => {
    const notFound = new GitCommandError("config", "exit", "none", {
      exitCode: 1,
    });
    const runner = fakeRunner(() => Promise.reject(notFound));
    expect(await readGitUserName(runner)).toBeUndefined();
  });

  it("runs only the fixed lookup", async () => {
    const calls: (readonly string[])[] = [];
    const runner = fakeRunner((command, args) => {
      calls.push([command, ...args]);
      return Promise.resolve("x\0");
    });
    await readGitUserName(runner);
    expect(calls).toEqual([["config", "-z", "--get", "user.name"]]);
  });
});

function fakeRunner(run: GitRunner["run"]): GitRunner {
  return { ...createGitRunner(git, tmpdir()), run };
}
