import { createTestRepo, type TestRepo } from "@tulis/testkit";
import { afterEach, describe, expect, it } from "vitest";
import { findGit } from "./find-git.js";
import { createGitRunner, type GitRunner } from "./git-runner.js";
import { listBranches } from "./list-branches.js";

const repos: TestRepo[] = [];

afterEach(() => {
  for (const repo of repos.splice(0)) repo.cleanup();
});

async function newRepo(branch = "main"): Promise<TestRepo> {
  const repo = await createTestRepo({ branch });
  repos.push(repo);
  return repo;
}

async function committed(branch = "main"): Promise<TestRepo> {
  const repo = await newRepo(branch);
  await repo.commit({ message: "one", files: { "a.md": "# A\n" } });
  return repo;
}

async function runnerFor(repo: TestRepo): Promise<GitRunner> {
  return createGitRunner(await findGit(), repo.dir);
}

/** A runner that gives this output for any command. */
function answering(refs: readonly string[]): GitRunner {
  return {
    git: { path: "/git", version: { major: 2, minor: 40, patch: 0 } },
    repoDir: "/repo",
    run: () => Promise.resolve(refs.join("\n")),
    start: () => {
      throw new Error("not used");
    },
  };
}

describe("listBranches", { timeout: 30_000 }, () => {
  it("is empty for a repo with no commits", async () => {
    expect(await listBranches(await runnerFor(await newRepo()))).toEqual([]);
  });

  it("gives local and origin branches once each, in order", async () => {
    const repo = await committed("zeta");
    for (const name of ["master", "main", "Beta", "alpha"]) {
      await repo.createBranch(name);
    }
    await repo.git(["update-ref", "refs/remotes/origin/main", "HEAD"]);
    await repo.git(["update-ref", "refs/remotes/origin/only-there", "HEAD"]);
    await repo.git(["update-ref", "refs/remotes/other/not-origin", "HEAD"]);
    await repo.git([
      "symbolic-ref",
      "refs/remotes/origin/HEAD",
      "refs/remotes/origin/main",
    ]);
    expect(await listBranches(await runnerFor(repo))).toEqual([
      "main",
      "master",
      "Beta",
      "alpha",
      "only-there",
      "zeta",
    ]);
  });

  it("leaves out names Tulis does not accept", async () => {
    const refs = ["refs/heads/-x", "refs/heads/good", "refs/heads/a..b"];
    expect(await listBranches(answering(refs))).toEqual(["good"]);
  });

  it("gives at most 1,000 names, keeping main", async () => {
    const refs = Array.from(
      { length: 1_001 },
      (_, i) => `refs/heads/b${String(i)}`,
    );
    const names = await listBranches(answering([...refs, "refs/heads/main"]));
    expect(names).toHaveLength(1_000);
    expect(names[0]).toBe("main");
  });
});
