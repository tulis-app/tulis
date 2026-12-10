import { mkdirSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { createTestRepo, type TestRepo } from "@tulis/testkit";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { findGit, type GitExecutable } from "../git/find-git.js";
import { createGitRunner, type GitRunner } from "../git/git-runner.js";
import { CacheError } from "./cache-error.js";
import { CACHE_PATH, findCacheLocation } from "./cache-location.js";
import { createTempFolders } from "../test-support/temp-folders.js";
import { problemOf } from "../test-support/problem-of.js";

let git: GitExecutable;
const repos: TestRepo[] = [];
const temp = createTempFolders("tulis-cl-");

beforeAll(async () => {
  git = await findGit();
});

afterEach(() => {
  for (const repo of repos.splice(0)) repo.cleanup();
  temp.removeAll();
});

async function newRepo(): Promise<TestRepo> {
  const repo = await createTestRepo();
  repos.push(repo);
  await repo.commit({ message: "first", files: { "doc.md": "text" } });
  return repo;
}

/** A runner whose rev-parse answers with `output`. */
function standIn(output: string): GitRunner {
  return {
    ...createGitRunner(git, temp.make()),
    run: () => Promise.resolve(output),
  };
}

describe("CACHE_PATH", () => {
  it("is tulis/cache", () => {
    expect(CACHE_PATH).toEqual(["tulis", "cache"]);
  });
});

describe("findCacheLocation", () => {
  it("gives the real .git folder of a plain repo", async () => {
    const repo = await newRepo();
    const location = await findCacheLocation(createGitRunner(git, repo.dir));
    expect(location.gitCommonDir).toBe(
      realpathSync.native(join(repo.dir, ".git")),
    );
  });

  it("gives the same folder from a subfolder of the checkout", async () => {
    const repo = await newRepo();
    mkdirSync(join(repo.dir, "sub", "deeper"), { recursive: true });
    const location = await findCacheLocation(
      createGitRunner(git, join(repo.dir, "sub", "deeper")),
    );
    expect(location.gitCommonDir).toBe(
      realpathSync.native(join(repo.dir, ".git")),
    );
  });

  it("gives a linked worktree the folder of its main checkout", async () => {
    const repo = await newRepo();
    const parent = temp.make();
    const worktree = join(parent, "wt");
    await repo.git(["worktree", "add", "-q", "-b", "other", worktree]);
    const main = await findCacheLocation(createGitRunner(git, repo.dir));
    const linked = await findCacheLocation(createGitRunner(git, worktree));
    expect(linked.gitCommonDir).toBe(main.gitCommonDir);
    expect(linked.gitCommonDir).toBe(
      realpathSync.native(join(repo.dir, ".git")),
    );
  });

  it("refuses a folder that is not a git repo", async () => {
    const folder = temp.make();
    expect(
      await problemOf(
        () => findCacheLocation(createGitRunner(git, folder)),
        CacheError,
      ),
    ).toBe("no-git-folder");
  });

  it("refuses empty output", async () => {
    expect(
      await problemOf(() => findCacheLocation(standIn("")), CacheError),
    ).toBe("no-git-folder");
    expect(
      await problemOf(() => findCacheLocation(standIn("\n")), CacheError),
    ).toBe("no-git-folder");
  });

  it("refuses output with a newline inside", async () => {
    expect(
      await problemOf(() => findCacheLocation(standIn("a\nb\n")), CacheError),
    ).toBe("no-git-folder");
  });

  it("refuses output with a NUL", async () => {
    const nul = String.fromCodePoint(0);
    expect(
      await problemOf(
        () => findCacheLocation(standIn(`a${nul}b\n`)),
        CacheError,
      ),
    ).toBe("no-git-folder");
  });

  it("refuses a folder that does not exist", async () => {
    expect(
      await problemOf(
        () => findCacheLocation(standIn("no-such-folder\n")),
        CacheError,
      ),
    ).toBe("no-git-folder");
  });

  it("accepts output with CRLF and resolves it against repoDir", async () => {
    const runner = standIn(".\r\n");
    const location = await findCacheLocation(runner);
    expect(location.gitCommonDir).toBe(realpathSync.native(runner.repoDir));
  });

  it("refuses a path that is a file", async () => {
    const parent = temp.make();
    const runner = {
      ...createGitRunner(git, parent),
      run: () => Promise.resolve("f\n"),
    };
    const { writeFileSync } = await import("node:fs");
    writeFileSync(join(parent, "f"), "x");
    expect(await problemOf(() => findCacheLocation(runner), CacheError)).toBe(
      "no-git-folder",
    );
  });
});
