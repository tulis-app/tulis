import { cloneTestRepo, createTestRepo, type TestRepo } from "@tulis/testkit";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { createCacheKey } from "../cache/cache-key.js";
import { findCacheLocation } from "../cache/cache-location.js";
import { writeHistoryState } from "../cache/history-state.js";
import { openCache } from "../cache/open-cache.js";
import { readPendingGroups } from "../cache/pending-state.js";
import { DEFAULT_CONFIG } from "../config/config-defaults.js";
import { findGit, type GitExecutable } from "../git/find-git.js";
import { createGitRunner } from "../git/git-runner.js";
import { docSettingsHash } from "../history/history-pass.js";
import type { SwapResult } from "../history/history-model.js";
import type { TemplateCounts } from "../templates/template-types.js";
import { updatePendingGroups } from "./pending-pass.js";

const T = 30_000;
const A = "aa".repeat(20);

const SWAPS: SwapResult = {
  groups: [],
  candidates: [
    {
      words: ["pick", "tap"],
      directions: [
        { from: "pick", to: "tap", swaps: 2, commits: 2, newestTime: 1 },
      ],
      commits: 2,
      examples: [{ commit: A, path: "docs/a.md", line: 2 }],
    },
  ],
  pairsOverLimit: 0,
  inCode: 0,
  inMarkup: 0,
};

function templateCounts(
  rows: readonly (readonly [string, number])[],
): TemplateCounts {
  return {
    repo: new Map(
      rows.map(
        ([text, docs], i) =>
          [`h${String(i)}`, { text, uses: docs, docs }] as const,
      ),
    ),
    docTypes: new Map(),
  };
}

const CLICK_SELECT = templateCounts([
  ["Click the {UI} button.", 3],
  ["Select the {UI} button.", 3],
  ["Click the {UI} icon now.", 2],
  ["Select the {UI} icon now.", 2],
]);

describe("updatePendingGroups", () => {
  let git: GitExecutable;
  let repos: TestRepo[] = [];

  beforeAll(async () => {
    git = await findGit();
  });

  afterEach(() => {
    for (const repo of repos) repo.cleanup();
    repos = [];
  });

  async function newRepo(): Promise<TestRepo> {
    const repo = await createTestRepo({ branch: "main" });
    repos.push(repo);
    await repo.commit({ message: "one", files: { "docs/a.md": "# A\n" } });
    return repo;
  }

  async function run(
    repo: TestRepo,
    templates: TemplateCounts,
    rejected: readonly { readonly variants: readonly string[] }[] = [],
  ) {
    return await updatePendingGroups({
      runner: createGitRunner(git, repo.dir),
      config: DEFAULT_CONFIG,
      groups: [],
      rejected,
      templates,
    });
  }

  async function saveHistory(repo: TestRepo, hash: string): Promise<void> {
    const runner = createGitRunner(git, repo.dir);
    const cache = await openCache(
      await findCacheLocation(runner),
      createCacheKey([]),
    );
    await writeHistoryState(cache, {
      lastCommit: A,
      docSettingsHash: hash,
      swaps: SWAPS,
    });
  }

  async function saved(repo: TestRepo) {
    const runner = createGitRunner(git, repo.dir);
    const cache = await openCache(
      await findCacheLocation(runner),
      createCacheKey([]),
    );
    return await readPendingGroups(cache);
  }

  it(
    "saves a template-only group when no history is stored",
    async () => {
      const repo = await newRepo();
      const result = await run(repo, CLICK_SELECT);
      expect(result.groups.map((g) => g.id)).toEqual(["click-select"]);
      expect(result.groups[0]?.history).toBeUndefined();
      expect(await saved(repo)).toEqual(result);
    },
    T,
  );

  it(
    "adds the stored history when it was read with the current settings",
    async () => {
      const repo = await newRepo();
      await saveHistory(repo, docSettingsHash(DEFAULT_CONFIG));
      const result = await run(repo, CLICK_SELECT);
      expect(result.groups.map((g) => g.id).sort()).toEqual([
        "click-select",
        "pick-tap",
      ]);
      expect(await saved(repo)).toEqual(result);
    },
    T,
  );

  it(
    "ignores stored history read with other doc settings",
    async () => {
      const repo = await newRepo();
      await saveHistory(repo, "ab".repeat(32));
      const result = await run(repo, CLICK_SELECT);
      expect(result.groups.map((g) => g.id)).toEqual(["click-select"]);
    },
    T,
  );

  it(
    "leaves out a rejected pair and replaces an earlier file",
    async () => {
      const repo = await newRepo();
      await run(repo, CLICK_SELECT);
      const result = await run(repo, CLICK_SELECT, [
        { variants: ["Select", "click"] },
      ]);
      expect(result.groups).toEqual([]);
      expect(await saved(repo)).toEqual({ groups: [], overLimit: 0 });
    },
    T,
  );

  it(
    "saves an empty list when nothing is common",
    async () => {
      const repo = await newRepo();
      const result = await run(repo, templateCounts([]));
      expect(result).toEqual({ groups: [], overLimit: 0 });
      expect(await saved(repo)).toEqual(result);
    },
    T,
  );

  it(
    "runs in a clone too (the history pass may have skipped it)",
    async () => {
      const repo = await newRepo();
      const clone = await cloneTestRepo(repo, { depth: 1 });
      repos.push(clone);
      const result = await run(clone, CLICK_SELECT);
      expect(result.groups).toHaveLength(1);
    },
    T,
  );
});
