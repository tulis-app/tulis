import { createTestRepo, type TestRepo } from "@tulis/testkit";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { createCacheKey } from "../cache/cache-key.js";
import { findCacheLocation } from "../cache/cache-location.js";
import { openCache, type OpenCache } from "../cache/open-cache.js";
import type { VariantGroup } from "../config/variants-types.js";
import { findGit, type GitExecutable } from "../git/find-git.js";
import { createGitRunner, type GitRunner } from "../git/git-runner.js";
import type { HistoryRead } from "./history-model.js";
import { findSwaps } from "./find-swaps.js";
import { readHistory } from "./read-history.js";

// Windows and Ubuntu CI are slower than a laptop, so tests that build a repo
// get a long timeout.
const T = 30_000;
const isDoc = (path: string): boolean =>
  path.startsWith("docs/") && path.endsWith(".md");
const key = createCacheKey([]);

const GROUPS: readonly VariantGroup[] = [
  {
    id: "login",
    kind: "verb-noun",
    noun: "login",
    verb: "log in",
    source: "seed",
  },
  {
    id: "click",
    kind: "synonym",
    variants: ["click", "select"],
    source: "team",
  },
];

/** Lines of plain prose that hold no swap word. */
function aDoc(eol: string): string {
  return [
    "# Account guide",
    "To login, open the page.",
    "Enter your name in the box.",
    "To login, enter the code.",
    "Then wait for the page to load.",
    "```",
    "login --user admin",
    "```",
    "To login, check the box.",
    "Please log in in the app today.",
    "",
  ].join(eol);
}

function bDoc(): string {
  return [
    "# Notes",
    "Click the Save button.",
    "Run `click-tool login` to start.",
    "Keep the page open while it loads.",
    "Send an e-mail to the team.",
    "Wait for the page to load.",
    "Check your e-mail again later.",
    "Close the page when you are done.",
    "",
  ].join("\n");
}

describe("findSwaps on a real repo", () => {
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
    const repo = await createTestRepo({ branch: "main" });
    repos.push(repo);
    return repo;
  }

  async function openFor(
    repo: TestRepo,
  ): Promise<{ runner: GitRunner; cache: OpenCache }> {
    const runner = createGitRunner(git, repo.dir);
    const location = await findCacheLocation(runner);
    return { runner, cache: await openCache(location, key) };
  }

  async function read(
    repo: TestRepo,
    opened: { runner: GitRunner; cache: OpenCache },
    sinceCommit?: string,
  ): Promise<HistoryRead> {
    return await readHistory({
      runner: opened.runner,
      ...(sinceCommit === undefined ? {} : { sinceCommit }),
      prodCommit: (await repo.git(["rev-parse", "HEAD"])).trim(),
      isDoc,
      maxCommits: 100,
      bulkCommitMaxFiles: 50,
    });
  }

  /** Builds the six commits, oldest first, and gives back their IDs. */
  async function buildHistory(repo: TestRepo): Promise<string[]> {
    const a = aDoc("\n");
    const b = bDoc();
    const c1 = await repo.commit({
      message: "one",
      files: { "docs/a.md": a, "docs/b.md": b },
    });
    const a2 = a
      .replaceAll("To login,", "To log in,")
      .replace("login --user admin", "log in --user admin");
    const c2 = await repo.commit({
      message: "two",
      files: { "docs/a.md": a2 },
    });
    const b3 = b.replace("Click the Save button.", "Select Save button.");
    const c3 = await repo.commit({
      message: "three",
      files: { "docs/b.md": b3 },
    });
    const a4 = a2.replace("log in in the app", "login in the app");
    const c4 = await repo.commit({
      message: "four",
      files: { "docs/a.md": a4 },
    });
    const b5 = b3
      .replaceAll("e-mail", "email")
      .replace("click-tool login", "click-tool logon");
    const c5 = await repo.commit({
      message: "five",
      files: { "docs/b.md": b5 },
    });
    const a6 = a4.replace("in the box.", "in a box.");
    const c6 = await repo.commit({
      message: "six",
      files: { "docs/a.md": a6 },
    });
    return [c1, c2, c3, c4, c5, c6];
  }

  it(
    "finds the swaps the scripted edits made, and nothing else",
    async () => {
      const repo = await newRepo();
      const [, c2, c3, c4, c5] = await buildHistory(repo);
      const history = await read(repo, await openFor(repo));
      expect(history.commits).toHaveLength(6);

      const result = findSwaps(history.commits, GROUPS);

      expect(result.pairsOverLimit).toBe(0);
      expect(result.inCode).toBe(2);
      expect(result.groups).toEqual([
        {
          groupId: "login",
          directions: [
            {
              from: "login",
              to: "log in",
              swaps: 3,
              commits: 1,
              newestTime: expect.any(Number) as number,
            },
            {
              from: "log in",
              to: "login",
              swaps: 1,
              commits: 1,
              newestTime: expect.any(Number) as number,
            },
          ],
          commits: 2,
          examples: [
            { commit: c4, path: "docs/a.md", line: 10 },
            { commit: c2, path: "docs/a.md", line: 2 },
            { commit: c2, path: "docs/a.md", line: 4 },
          ],
        },
        {
          groupId: "click",
          directions: [
            {
              from: "click",
              to: "select",
              swaps: 1,
              commits: 1,
              newestTime: expect.any(Number) as number,
            },
          ],
          commits: 1,
          examples: [{ commit: c3, path: "docs/b.md", line: 2 }],
        },
      ]);
      expect(result.candidates).toEqual([
        {
          words: ["e-mail", "email"],
          directions: [
            {
              from: "e-mail",
              to: "email",
              swaps: 2,
              commits: 1,
              newestTime: expect.any(Number) as number,
            },
          ],
          commits: 1,
          examples: [
            { commit: c5, path: "docs/b.md", line: 5 },
            { commit: c5, path: "docs/b.md", line: 7 },
          ],
        },
      ]);
    },
    T,
  );

  it(
    "finds nothing on a second read after the progress was saved",
    async () => {
      const repo = await newRepo();
      await buildHistory(repo);
      const opened = await openFor(repo);
      const first = await read(repo, opened);

      const second = await read(repo, opened, first.readUpTo);
      expect(second.commits).toEqual([]);
      expect(findSwaps(second.commits, GROUPS)).toEqual({
        groups: [],
        candidates: [],
        pairsOverLimit: 0,
        inCode: 0,
        inMarkup: 0,
      });
    },
    T,
  );

  it(
    "finds the same swaps when the doc has CRLF line ends",
    async () => {
      const repo = await newRepo();
      const a = aDoc("\r\n");
      await repo.commit({ message: "one", files: { "docs/a.md": a } });
      const a2 = a
        .replaceAll("To login,", "To log in,")
        .replace("login --user admin", "log in --user admin");
      await repo.commit({ message: "two", files: { "docs/a.md": a2 } });

      const history = await read(repo, await openFor(repo));
      const result = findSwaps(history.commits, GROUPS);

      expect(result.inCode).toBe(1);
      expect(result.candidates).toEqual([]);
      expect(result.groups).toHaveLength(1);
      expect(result.groups[0]).toMatchObject({
        groupId: "login",
        commits: 1,
        directions: [{ from: "login", to: "log in", swaps: 3, commits: 1 }],
        examples: [
          { path: "docs/a.md", line: 2 },
          { path: "docs/a.md", line: 4 },
          { path: "docs/a.md", line: 9 },
        ],
      });
    },
    T,
  );
});
