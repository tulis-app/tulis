import { existsSync, readFileSync, rmSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { createTestRepo, type TestRepo } from "@tulis/testkit";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { CacheError } from "../cache/cache-error.js";
import { DEFAULT_CONFIG } from "../config/config-defaults.js";
import type { VariantGroup } from "../config/variants-types.js";
import { findGit, type GitExecutable } from "../git/find-git.js";
import { createGitRunner } from "../git/git-runner.js";
import { problemOf } from "../test-support/problem-of.js";
import { createTempFolders } from "../test-support/temp-folders.js";
import { runHistoryPass } from "./history-pass.js";

const T = 30_000;
const isWindows = process.platform === "win32";
const temp = createTempFolders("tulis-hp-");
const GROUPS: readonly VariantGroup[] = [
  {
    id: "login",
    kind: "verb-noun",
    noun: "login",
    verb: "log in",
    source: "seed",
  },
];
const BASE = "# Guide\nTo login, open the page.\nPress the green button.\n";

describe("runHistoryPass security", () => {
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
    temp.removeAll();
  });

  async function newRepo(): Promise<TestRepo> {
    const repo = await createTestRepo({ branch: "main" });
    repos.push(repo);
    return repo;
  }

  async function pass(repo: TestRepo) {
    return await runHistoryPass({
      runner: createGitRunner(git, repo.dir),
      config: DEFAULT_CONFIG,
      groups: GROUPS,
      prodCommit: (await repo.git(["rev-parse", "HEAD"])).trim(),
    });
  }

  it.skipIf(isWindows)(
    "does not write through a linked tulis/cache folder",
    async () => {
      const repo = await newRepo();
      await repo.commit({ message: "one", files: { "docs/a.md": BASE } });
      await repo.commit({
        message: "two",
        files: { "docs/a.md": BASE.replace("login,", "log in,") },
      });
      const outside = temp.make();
      // Control: with a real folder the pass writes history.json.
      await pass(repo);
      expect(
        existsSync(join(repo.dir, ".git", "tulis", "cache", "history.json")),
      ).toBe(true);

      rmSync(join(repo.dir, ".git", "tulis"), { recursive: true, force: true });
      symlinkSync(outside, join(repo.dir, ".git", "tulis"));
      const problem = await problemOf(() => pass(repo), CacheError);
      expect(problem).toBe("not-a-real-folder");
      expect(existsSync(join(outside, "cache", "history.json"))).toBe(false);
    },
    T,
  );

  it.skipIf(isWindows)(
    "does not write through a linked cache folder inside tulis",
    async () => {
      const repo = await newRepo();
      await repo.commit({ message: "one", files: { "docs/a.md": BASE } });
      await repo.commit({
        message: "two",
        files: { "docs/a.md": BASE.replace("login,", "log in,") },
      });
      await pass(repo);
      const cacheDir = join(repo.dir, ".git", "tulis", "cache");
      rmSync(cacheDir, { recursive: true, force: true });
      const outside = temp.make();
      symlinkSync(outside, cacheDir);
      const problem = await problemOf(() => pass(repo), CacheError);
      expect(problem).toBe("not-a-real-folder");
      expect(existsSync(join(outside, "history.json"))).toBe(false);
    },
    T,
  );

  it(
    "reads a doc whose path starts with a dash",
    async () => {
      const repo = await newRepo();
      await repo.commit({ message: "one", files: { "-a.md": BASE } });
      await repo.commit({
        message: "two",
        files: { "-a.md": BASE.replace("login,", "log in,") },
      });
      const result = await pass(repo);
      expect(result).toMatchObject({
        kind: "read",
        commitsListed: 2,
        groupSwaps: 1,
      });
    },
    T,
  );

  it(
    "passes a fake revert message through to the noisy filter untouched",
    async () => {
      const repo = await newRepo();
      await repo.commit({ message: "one", files: { "docs/a.md": BASE } });
      await repo.commit({
        message: "two",
        files: { "docs/a.md": BASE.replace("login,", "log in,") },
      });
      const unrelated = "cd".repeat(20);
      await repo.commit({
        message: `Tidy\n\nThis reverts commit ${unrelated}.\nRevert "two"`,
        files: { "docs/b.md": "# Other\nSome words here.\n" },
      });
      const result = await pass(repo);
      // The fake revert names a commit that is not in the read, so the swap
      // stays counted. The revert commit itself is left out of the evidence.
      expect(result).toMatchObject({ kind: "read", groupSwaps: 1 });
      const text = readFileSync(
        join(repo.dir, ".git", "tulis", "cache", "history.json"),
        "utf8",
      );
      expect(text).not.toContain(unrelated);
    },
    T,
  );
});
