import {
  mkdirSync,
  mkdtempSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { createTestRepo, isGitAtLeast, type TestRepo } from "@tulis/testkit";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { readCommitDate } from "./commit-date.js";
import { findGit, type GitExecutable } from "./find-git.js";
import {
  createGitRunner,
  GitCommandError,
  type GitRunner,
} from "./git-runner.js";
import { resolveHead } from "./merge-base.js";
import { findRepoRoot } from "./repo-root.js";

const TIMEOUT = 30_000;
// File links need admin rights on Windows.
const isWindows = process.platform === "win32";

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

async function repoWithDoc(): Promise<TestRepo> {
  const repo = await createTestRepo();
  repos.push(repo);
  await repo.commit({ message: "docs", files: { "docs/a.md": "# A\n" } });
  return repo;
}

/** A folder next to the repo, removed with it. */
function besideRepo(repo: TestRepo, name: string): string {
  return join(dirname(repo.dir), name);
}

/** A folder in the repo laid out as a repo of its own, with `worktree` as its root. */
function plantFolder(repo: TestRepo, worktree: string): string {
  repo.writeFile("vendor/HEAD", "ref: refs/heads/main\n");
  repo.writeFile("vendor/objects/keep", "");
  repo.writeFile("vendor/refs/keep", "");
  repo.writeFile(
    "vendor/config",
    `[core]\n\trepositoryformatversion = 0\n\tbare = false\n\tworktree = ${worktree}\n`,
  );
  return join(repo.dir, "vendor");
}

/** The root is found from `start`, and git still reads that repo from there. */
async function expectRoot(start: string, root: string): Promise<void> {
  const found = await findRepoRoot(createGitRunner(git, start));
  expect(found).toEqual({ kind: "found", root: resolve(root) });
  const runner = createGitRunner(git, root);
  const head = await resolveHead(runner);
  expect(head).toBeDefined();
  expect(await readCommitDate(runner, head ?? "")).toMatch(/^\d{4}-/);
}

describe("findRepoRoot", () => {
  it("finds the root of a repo, also from a subfolder", async () => {
    const repo = await repoWithDoc();
    await expectRoot(repo.dir, repo.dir);
    await expectRoot(join(repo.dir, "docs"), repo.dir);
  });

  it("finds a linked worktree", { timeout: TIMEOUT }, async () => {
    const repo = await repoWithDoc();
    const worktree = besideRepo(repo, "linked");
    await repo.git(["worktree", "add", "-q", "-b", "other", worktree]);
    await expectRoot(worktree, worktree);
    await expectRoot(join(worktree, "docs"), worktree);
  });

  it(
    "finds a linked worktree of a bare clone",
    { timeout: TIMEOUT },
    async () => {
      const repo = await repoWithDoc();
      const bare = besideRepo(repo, "bare.git");
      const worktree = besideRepo(repo, "from-bare");
      await repo.git(["clone", "-q", "--bare", "--", repo.dir, bare]);
      await repo.git(["-C", bare, "worktree", "add", "-q", worktree, "main"]);
      await expectRoot(worktree, worktree);
      await expectRoot(join(worktree, "docs"), worktree);
      // Many people keep the worktrees inside the bare clone itself.
      const inside = join(bare, "work");
      await repo.git(["-C", bare, "worktree", "add", "-q", "-b", "w", inside]);
      await expectRoot(inside, inside);
      await expectRoot(join(inside, "docs"), inside);
    },
  );

  it("finds a submodule", { timeout: TIMEOUT }, async () => {
    const inner = await repoWithDoc();
    const repo = await repoWithDoc();
    await repo.git(["submodule", "add", "-q", "--", inner.dir, "sub"]);
    const sub = join(repo.dir, "sub");
    await expectRoot(sub, sub);
    await expectRoot(join(sub, "docs"), sub);
  });

  it(
    "finds a repo whose git folder is kept elsewhere",
    { timeout: TIMEOUT },
    async () => {
      const repo = await repoWithDoc();
      const gitDir = besideRepo(repo, "kept.git");
      await repo.git(["init", "-q", "--separate-git-dir", gitDir]);
      await expectRoot(repo.dir, repo.dir);
      await expectRoot(join(repo.dir, "docs"), repo.dir);
    },
  );

  it("finds a repo whose .git is a link to a folder", async () => {
    const repo = await repoWithDoc();
    const moved = besideRepo(repo, "moved.git");
    renameSync(join(repo.dir, ".git"), moved);
    // A junction needs no admin rights on Windows; elsewhere it is a link.
    symlinkSync(moved, join(repo.dir, ".git"), "junction");
    await expectRoot(repo.dir, repo.dir);
  });

  it.skipIf(isWindows)(
    "finds a repo whose .git is a link to a .git file",
    async () => {
      const repo = await repoWithDoc();
      await repo.git([
        "init",
        "-q",
        "--separate-git-dir",
        besideRepo(repo, "kept.git"),
      ]);
      const moved = besideRepo(repo, "git-file");
      renameSync(join(repo.dir, ".git"), moved);
      symlinkSync(moved, join(repo.dir, ".git"));
      await expectRoot(repo.dir, repo.dir);
    },
  );

  it("finds the root from a folder reached through a link", async () => {
    const repo = await repoWithDoc();
    const toRoot = besideRepo(repo, "to-root");
    const toDocs = besideRepo(repo, "to-docs");
    // Junctions need no admin rights on Windows; elsewhere they are links.
    symlinkSync(repo.dir, toRoot, "junction");
    symlinkSync(join(repo.dir, "docs"), toDocs, "junction");
    await expectRoot(toRoot, repo.dir);
    await expectRoot(join(toRoot, "docs"), repo.dir);
    await expectRoot(toDocs, repo.dir);
  });

  it("answers with git's own line outside any repo", async () => {
    const folder = realpathSync.native(
      mkdtempSync(join(tmpdir(), "tulis-root-")),
    );
    folders.push(folder);
    const found = await findRepoRoot(createGitRunner(git, folder));
    expect(found.kind).toBe("not-a-repo");
    expect(found).toHaveProperty(
      "gitMessage",
      expect.stringContaining("not a git repository"),
    );
  });

  // git before 2.38 has no safe.bareRepository: it takes the folder as a repo
  // and Tulis refuses the root it names, with no line from git.
  it("refuses a folder that is only laid out as a repo", async () => {
    const repo = await repoWithDoc();
    const planted = plantFolder(repo, ".");
    // Control: plain git takes the folder as a repo of its own.
    const plain = await repo.git([
      "-c",
      "safe.bareRepository=all",
      "-C",
      planted,
      "rev-parse",
      "--show-toplevel",
    ]);
    expect(resolve(plain.trim())).toBe(resolve(planted));
    const found = await findRepoRoot(createGitRunner(git, planted));
    expect(found.kind).toBe("not-a-repo");
    expect(found).toHaveProperty(
      "gitMessage",
      isGitAtLeast(2, 38)
        ? expect.stringContaining("safe.bareRepository")
        : undefined,
    );
  });

  describe("with git before 2.38, which uses such a folder", () => {
    /** A git that answers `rev-parse --show-toplevel` with `root`. */
    function answering(root: string): GitRunner {
      return {
        git,
        repoDir: root,
        run: () => Promise.resolve(`${root}\n`),
        start: () => {
          throw new Error("not used");
        },
      };
    }

    function emptyFolder(): string {
      const folder = mkdtempSync(join(tmpdir(), "tulis-root-"));
      folders.push(folder);
      return folder;
    }

    it("refuses a root without .git", async () => {
      const root = emptyFolder();
      expect(await findRepoRoot(answering(root))).toEqual({
        kind: "not-a-repo",
        gitMessage: undefined,
      });
      // Control: the same answer is accepted once .git is there.
      mkdirSync(join(root, ".git"));
      expect(await findRepoRoot(answering(root))).toEqual({
        kind: "found",
        root: resolve(root),
      });
    });

    it("refuses another repo that the folder names as its root", async () => {
      const other = await repoWithDoc();
      const repo = await repoWithDoc();
      // Git's settings files take forward slashes on every system.
      const planted = plantFolder(repo, other.dir.replaceAll("\\", "/"));
      // Plain git told to allow such folders answers as older git does.
      const answer = await repo.git([
        "-c",
        "safe.bareRepository=all",
        "-C",
        planted,
        "rev-parse",
        "--show-toplevel",
      ]);
      expect(resolve(answer.trim())).toBe(resolve(other.dir));
      const runner = { ...answering(other.dir), repoDir: planted };
      expect(await findRepoRoot(runner)).toEqual({
        kind: "not-a-repo",
        gitMessage: undefined,
      });
      // A folder next to that repo whose name starts the same is outside it.
      const sibling = `${other.dir}-notes`;
      mkdirSync(sibling);
      expect(await findRepoRoot({ ...runner, repoDir: sibling })).toEqual({
        kind: "not-a-repo",
        gitMessage: undefined,
      });
      // Control: the same answer is accepted from inside that repo.
      const inside = { ...runner, repoDir: join(other.dir, "docs") };
      expect(await findRepoRoot(inside)).toEqual({
        kind: "found",
        root: resolve(other.dir),
      });
    });

    it("refuses a root whose .git link leads nowhere", async () => {
      const root = emptyFolder();
      symlinkSync(join(root, "gone"), join(root, ".git"), "junction");
      expect(await findRepoRoot(answering(root))).toEqual({
        kind: "not-a-repo",
        gitMessage: undefined,
      });
    });
  });

  it("passes on a git failure that is not about the repo", async () => {
    const failed = new GitCommandError("rev-parse", "timeout", "too slow");
    const runner: GitRunner = {
      git,
      repoDir: tmpdir(),
      run: () => Promise.reject(failed),
      start: () => {
        throw new Error("not used");
      },
    };
    await expect(findRepoRoot(runner)).rejects.toBe(failed);
  });
});
