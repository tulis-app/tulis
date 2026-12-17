import { createTestRepo, type TestRepo } from "@tulis/testkit";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { createCacheKey } from "../cache/cache-key.js";
import { findCacheLocation } from "../cache/cache-location.js";
import { openCache } from "../cache/open-cache.js";
import type { VariantGroup } from "../config/variants-types.js";
import { findGit, type GitExecutable } from "../git/find-git.js";
import { createGitRunner } from "../git/git-runner.js";
import { findSwaps } from "./find-swaps.js";
import type { HistoryRead } from "./history-model.js";
import { readHistory } from "./read-history.js";

const T = 30_000;
const key = createCacheKey([]);
const isDoc = (path: string): boolean =>
  path.startsWith("docs/") && path.endsWith(".md");

const GROUPS: readonly VariantGroup[] = [
  {
    id: "login",
    kind: "verb-noun",
    noun: "login",
    verb: "log in",
    source: "seed",
  },
];

function page(n: number, word: string): string {
  return `Open the ${word} page, number ${String(n)}.\n`;
}

describe("readHistory leaves noisy commits out", () => {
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

  async function head(repo: TestRepo): Promise<string> {
    return (await repo.git(["rev-parse", "HEAD"])).trim();
  }

  async function readAll(
    repo: TestRepo,
    extra: { maxCommits?: number } = {},
  ): Promise<HistoryRead> {
    const runner = createGitRunner(git, repo.dir);
    const cache = await openCache(await findCacheLocation(runner), key);
    return await readHistory({
      runner,
      cache,
      prodCommit: await head(repo),
      isDoc,
      maxCommits: 100,
      bulkCommitMaxFiles: 10,
      ...extra,
    });
  }

  /** Builds the repo and gives the ID of each commit by name. */
  async function build(): Promise<{
    readonly repo: TestRepo;
    readonly ids: Record<string, string>;
  }> {
    const repo = await createTestRepo({ branch: "main" });
    repos.push(repo);
    const ids: Record<string, string> = {};
    ids["base"] = await repo.commit({
      message: "base",
      files: {
        "docs/d1.md": page(1, "login"),
        "docs/d2.md": page(2, "login"),
        "docs/d3.md": page(3, "login"),
        "docs/d4.md": page(4, "login"),
        "docs/d5.md": page(5, "login"),
        "docs/wrap.md": "Read the intro first, then\nthe guide that follows.\n",
        "docs/list.md": "* first item\n* second item\n",
        "docs/move.md": "This doc will move to a new place.\n",
      },
    });
    ids["normal1"] = await repo.commit({
      message: "normal one",
      files: { "docs/d1.md": page(1, "log in") },
    });
    ids["normal2"] = await repo.commit({
      message: "normal two",
      files: { "docs/d2.md": page(2, "log in") },
    });
    ids["undone"] = await repo.commit({
      message: "swap that is undone",
      files: { "docs/d3.md": page(3, "log in") },
    });
    await repo.git(["revert", "--no-edit", ids["undone"]]);
    ids["revert"] = await head(repo);
    const extra: Record<string, string> = { "docs/d4.md": page(4, "log in") };
    for (let n = 0; n < 10; n += 1) {
      extra[`docs/extra-${String(n)}.md`] = `Extra page ${String(n)}.\n`;
    }
    ids["bulk"] = await repo.commit({ message: "bulk", files: extra });
    await repo.git(["mv", "docs/move.md", "docs/moved.md"]);
    await repo.git(["commit", "-q", "-m", "move a doc"]);
    ids["move"] = await head(repo);
    ids["format"] = await repo.commit({
      message: "re-wrap and list markers",
      files: {
        "docs/wrap.md": "Read the intro first, then the guide that follows.\n",
        "docs/list.md": "- first item\n- second item\n",
      },
    });
    ids["normal3"] = await repo.commit({
      message: "normal three",
      files: { "docs/d5.md": page(5, "log in") },
    });
    return { repo, ids };
  }

  it(
    "keeps the normal commits and names each other commit with its reason",
    async () => {
      const { repo, ids } = await build();
      const read = await readAll(repo);
      expect(read.commits.map((c) => c.commit.id)).toEqual([
        ids["normal3"],
        ids["normal2"],
        ids["normal1"],
        ids["base"],
      ]);
      expect(read.skippedCommits).toEqual([
        { id: ids["format"], reason: "formatting-only" },
        { id: ids["move"], reason: "renames-only" },
        { id: ids["bulk"], reason: "bulk" },
        { id: ids["revert"], reason: "revert" },
        { id: ids["undone"], reason: "reverted" },
      ]);
      expect(read.reachedLimit).toBe(false);
      expect(read.readUpTo).toBe(await head(repo));

      const swaps = findSwaps(read.commits, GROUPS);
      expect(swaps.groups).toHaveLength(1);
      expect(swaps.groups[0]?.directions).toMatchObject([
        { from: "login", to: "log in", swaps: 3, commits: 3 },
      ]);
      expect(swaps.groups[0]?.commits).toBe(3);
    },
    T,
  );

  it(
    "counts left-out commits in the history depth",
    async () => {
      const { repo, ids } = await build();
      const read = await readAll(repo, { maxCommits: 4 });
      expect(read.reachedLimit).toBe(true);
      expect(read.commits.map((c) => c.commit.id)).toEqual([ids["normal3"]]);
      expect(read.skippedCommits).toEqual([
        { id: ids["format"], reason: "formatting-only" },
        { id: ids["move"], reason: "renames-only" },
        { id: ids["bulk"], reason: "bulk" },
      ]);
    },
    T,
  );

  it(
    "gives the same answer as before when no commit is noisy",
    async () => {
      const repo = await createTestRepo({ branch: "main" });
      repos.push(repo);
      await repo.commit({
        message: "one",
        files: { "docs/a.md": page(1, "login") },
      });
      const second = await repo.commit({
        message: "two",
        files: { "docs/a.md": page(1, "log in") },
      });
      const read = await readAll(repo);
      expect(read.skippedCommits).toEqual([]);
      expect(read.commits[0]?.commit.id).toBe(second);
      expect(read.commits[0]?.edits[0]?.changes).toHaveLength(1);
    },
    T,
  );
});
