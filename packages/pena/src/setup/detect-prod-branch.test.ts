import { createTestRepo, type TestRepo } from "@tulis/testkit";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { findGit, type GitExecutable } from "../git/find-git.js";
import {
  GitCommandError,
  createGitRunner,
  type GitRunner,
} from "../git/git-runner.js";
import { detectProdBranch } from "./detect-prod-branch.js";
import { UnclearProdBranchError } from "./setup-model.js";

const TIMEOUT = { timeout: 30_000 };
const RIGHT_TO_LEFT = String.fromCodePoint(0x202e);
let git: GitExecutable;
const repos: TestRepo[] = [];

beforeAll(async () => {
  git = await findGit();
});

afterEach(() => {
  for (const repo of repos.splice(0)) repo.cleanup();
});

/** A repo with one commit, on `branch`. */
async function newRepo(branch: string): Promise<TestRepo> {
  const repo = await createTestRepo({ branch });
  repos.push(repo);
  await repo.commit({ message: "one", files: { "a.md": "1" } });
  return repo;
}

async function addRef(repo: TestRepo, ref: string): Promise<void> {
  await repo.git(["update-ref", ref, "HEAD"]);
}

async function pointOriginHead(repo: TestRepo, branch: string): Promise<void> {
  await repo.git([
    "symbolic-ref",
    "refs/remotes/origin/HEAD",
    `refs/remotes/origin/${branch}`,
  ]);
}

async function detect(repo: TestRepo): Promise<string> {
  return (await detectProdBranch(createGitRunner(git, repo.dir))).ref;
}

/** A runner that records every argument given to git. */
function recording(repo: TestRepo, seen: string[]): GitRunner {
  const runner = createGitRunner(git, repo.dir);
  return {
    ...runner,
    run(command, args, options) {
      seen.push(...args);
      return runner.run(command, args, options);
    },
  };
}

describe("detectProdBranch", () => {
  it(
    "takes the branch origin/HEAD points at before main",
    TIMEOUT,
    async () => {
      const repo = await newRepo("main");
      await addRef(repo, "refs/remotes/origin/release/2");
      await pointOriginHead(repo, "release/2");
      expect(await detect(repo)).toBe("refs/remotes/origin/release/2");
    },
  );

  it("passes over a dangling origin/HEAD", TIMEOUT, async () => {
    const repo = await newRepo("main");
    await pointOriginHead(repo, "gone");
    expect(await detect(repo)).toBe("refs/heads/main");
  });

  it("takes main before master", TIMEOUT, async () => {
    const repo = await newRepo("master");
    await addRef(repo, "refs/heads/main");
    expect(await detect(repo)).toBe("refs/heads/main");
  });

  it("takes master before other branches", TIMEOUT, async () => {
    const repo = await newRepo("dev");
    await addRef(repo, "refs/heads/master");
    expect(await detect(repo)).toBe("refs/heads/master");
  });

  it("finds main when it is only on origin", TIMEOUT, async () => {
    const repo = await newRepo("work");
    await addRef(repo, "refs/remotes/origin/main");
    expect(await detect(repo)).toBe("refs/remotes/origin/main");
  });

  it("takes the only branch, local and on origin", TIMEOUT, async () => {
    const repo = await newRepo("trunk");
    await addRef(repo, "refs/remotes/origin/trunk");
    await pointOriginHead(repo, "gone");
    await addRef(repo, "refs/remotes/other/elsewhere");
    expect(await detect(repo)).toBe("refs/remotes/origin/trunk");
  });

  it("does not count origin/HEAD as a branch", TIMEOUT, async () => {
    const repo = await newRepo("trunk");
    // An origin/HEAD that holds a commit itself is listed by git as a ref.
    await addRef(repo, "refs/remotes/origin/HEAD");
    expect(await detect(repo)).toBe("refs/heads/trunk");
  });

  it("gives up when there are two other branches", TIMEOUT, async () => {
    const repo = await newRepo("dev");
    await addRef(repo, "refs/remotes/origin/next");
    await expect(detect(repo)).rejects.toThrow(UnclearProdBranchError);
  });

  it("passes on other git failures", TIMEOUT, async () => {
    const repo = await newRepo("main");
    const runner = createGitRunner(git, repo.dir);
    const failing: GitRunner = {
      ...runner,
      run: () =>
        Promise.reject(
          new GitCommandError("rev-parse", "exit", "broken", { exitCode: 128 }),
        ),
    };
    await expect(detectProdBranch(failing)).rejects.toThrow("broken");
  });

  it("passes on a failure while looking up a branch", TIMEOUT, async () => {
    const repo = await newRepo("main");
    const runner = createGitRunner(git, repo.dir);
    const failing: GitRunner = {
      ...runner,
      run: (command, args, options) =>
        args.includes("refs/heads/main^{commit}")
          ? Promise.reject(
              new GitCommandError("rev-parse", "exit", "broken", {
                exitCode: 128,
              }),
            )
          : runner.run(command, args, options),
    };
    await expect(detectProdBranch(failing)).rejects.toThrow("broken");
  });

  it(
    "never gives git a branch that looks like an option",
    TIMEOUT,
    async () => {
      const repo = await newRepo("dev");
      await addRef(repo, "refs/heads/--all");
      await repo.git(["symbolic-ref", "HEAD", "refs/heads/--all"]);
      await repo.git(["update-ref", "-d", "refs/heads/dev"]);
      // Control: on its own the name is read as an option.
      expect(await repo.git(["rev-parse", "--all"])).not.toContain("--all");

      const seen: string[] = [];
      await expect(detectProdBranch(recording(repo, seen))).rejects.toThrow(
        UnclearProdBranchError,
      );
      expect(seen).not.toContain("--all");
      expect(seen.filter((arg) => arg.startsWith("--all"))).toEqual([]);
    },
  );

  it("uses a bidi branch name only inside full refs", TIMEOUT, async () => {
    const name = `a${RIGHT_TO_LEFT}b`;
    const repo = await newRepo(name);
    const seen: string[] = [];
    const found = await detectProdBranch(recording(repo, seen));
    expect(found.branch).toBe(name);
    const withName = seen.filter((arg) => arg.includes(RIGHT_TO_LEFT));
    expect(withName.length).toBeGreaterThan(0);
    expect(withName.every((arg) => arg.startsWith("refs/"))).toBe(true);
  });
});
