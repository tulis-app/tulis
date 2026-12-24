import {
  existsSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { createTestRepo, type TestRepo } from "@tulis/testkit";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { createCacheKey } from "../cache/cache-key.js";
import { findCacheLocation } from "../cache/cache-location.js";
import { readCacheState, writeCacheState } from "../cache/cache-state.js";
import { openCache, type OpenCache } from "../cache/open-cache.js";
import { readSavedIndex } from "../cache/saved-indexes.js";
import { DEFAULT_CONFIG } from "../config/config-defaults.js";
import type { TulisConfig } from "../config/config-types.js";
import type { VariantGroup } from "../config/variants-types.js";
import { findGit, type GitExecutable } from "../git/find-git.js";
import {
  createGitRunner,
  type GitRunner,
  GitCommandError,
} from "../git/git-runner.js";
import {
  buildIndex,
  type BuildIndexOptions,
  type BuiltIndex,
  type IndexWarning,
} from "./build-index.js";
import { parseSavedIndex } from "./saved-index.js";

// Each test indexes a real repo through worker threads: 60 seconds each.
const T = 60_000;
const DAY = 24 * 60 * 60 * 1000;

const CONFIG: TulisConfig = {
  ...DEFAULT_CONFIG,
  include: ["docs/**/*.md", "docs/**/*.mdx"],
  docTypes: { frontmatterKey: "type", rules: [] },
};

const SIGN_IN: VariantGroup = {
  id: "sign-in",
  kind: "synonym",
  variants: ["sign in", "log in"],
  source: "team",
};

function doc(title: string, body: string): string {
  return `# ${title}\n\nYou log in with Kubernetes. ${body}\n`;
}

const FILES: Readonly<Record<string, string>> = {
  "docs/a.md": doc("Alpha guide", "Alpha one."),
  "docs/b.md": doc("Bravo guide", "Bravo one."),
  "docs/c.md": doc("Charlie guide", "Charlie one."),
  "docs/d.md": doc("Delta guide", "Delta one."),
  "docs/e.md": doc("Echo guide", "Echo one."),
  "docs/notes.txt": "not a doc",
};

let git: GitExecutable;
let repos: TestRepo[] = [];

beforeAll(async () => {
  git = await findGit();
});

afterEach(() => {
  for (const repo of repos) repo.cleanup();
  repos = [];
});

async function makeRepo(
  files: Readonly<Record<string, string>> = FILES,
): Promise<{ repo: TestRepo; runner: GitRunner }> {
  const repo = await createTestRepo();
  repos.push(repo);
  await repo.commit({ message: "docs", files });
  return { repo, runner: createGitRunner(git, repo.dir) };
}

function run(
  runner: GitRunner,
  extra: Partial<BuildIndexOptions> = {},
): Promise<BuiltIndex> {
  // One worker: each worker thread takes seconds to load.
  return buildIndex({
    runner,
    config: CONFIG,
    groups: [SIGN_IN],
    workers: 1,
    ...extra,
  });
}

function cacheDir(repo: TestRepo, ...parts: string[]): string {
  return join(repo.dir, ".git", "tulis", "cache", ...parts);
}

async function openTestCache(runner: GitRunner): Promise<OpenCache> {
  return openCache(await findCacheLocation(runner), createCacheKey([SIGN_IN]));
}

async function head(repo: TestRepo): Promise<string> {
  return (await repo.git(["rev-parse", "HEAD"])).trim();
}

function results(index: BuiltIndex): unknown {
  return {
    docs: index.docs,
    counts: index.counts,
    properNouns: [...index.properNouns],
    warnings: index.warnings,
    moreWarnings: index.moreWarnings,
  };
}

function names(folder: string): string[] {
  return existsSync(folder) ? readdirSync(folder).sort() : [];
}

/** The paths of the docs that hit the time limit in this run. */
function timedOutPaths(index: {
  readonly warnings: readonly IndexWarning[];
}): string[] {
  return index.warnings.flatMap((warning) =>
    warning.kind === "skipped-doc" && warning.reason === "time-limit"
      ? [warning.path]
      : [],
  );
}

describe("buildIndex freshness", () => {
  it(
    "first run is full, prunes, and saves an index and the state",
    { timeout: T },
    async () => {
      const { repo, runner } = await makeRepo();
      const first = await run(runner);
      expect(first.freshness).toBe("full");
      expect(first.pruned).toEqual({ manifests: 0, savedIndexes: 0, blobs: 0 });
      const commit = await head(repo);
      expect(names(cacheDir(repo, "indexes"))).toEqual([`${commit}.json`]);
      expect(existsSync(cacheDir(repo, "state.json"))).toBe(true);
      const state = await readCacheState(await openTestCache(runner));
      expect(state.recent).toEqual([commit]);
      expect(state.prunedAt).toBeTypeOf("number");
    },
  );

  it(
    "answers from the saved index when nothing moved, reading no entry",
    { timeout: T },
    async () => {
      const { repo, runner } = await makeRepo();
      const first = await run(runner);
      const progress: { done: number; total: number }[] = [];
      const second = await run(runner, { onProgress: (p) => progress.push(p) });
      expect(second.freshness).toBe("unchanged");
      expect(second.pruned).toBeUndefined();
      expect(second.stats.analysed).toBe(0);
      expect(second.stats.fromCache).toBe(
        first.stats.fromCache + first.stats.analysed,
      );
      expect(progress).toEqual([{ done: 5, total: 5 }]);

      rmSync(cacheDir(repo, "blobs"), { recursive: true });
      const third = await run(runner);
      expect(third.freshness).toBe("unchanged");
      expect(results(third)).toEqual(results(first));
      expect(third.properNouns).toBeInstanceOf(Set);
      // Nothing was written: the entries are still gone.
      expect(existsSync(cacheDir(repo, "blobs"))).toBe(false);
    },
  );

  it(
    "lists only the changes of a new commit and matches a full run",
    { timeout: T },
    async () => {
      const { repo, runner } = await makeRepo();
      // A symlink at a doc path, removed by the next commit.
      const target = join(repo.dir, "target.bin");
      writeFileSync(target, "a.md");
      const blob = (await repo.git(["hash-object", "-w", "--", target])).trim();
      await repo.git([
        "update-index",
        "--add",
        "--cacheinfo",
        `120000,${blob},docs/link.md`,
      ]);
      await repo.git(["commit", "-q", "-m", "link"]);
      // The base commit really holds the link (mode 120000).
      expect(await repo.git(["ls-tree", "HEAD", "docs/link.md"])).toMatch(
        /^120000 blob /,
      );
      const first = await run(runner);
      expect(first.warnings).toContainEqual({
        kind: "skipped-entry",
        path: "docs/link.md",
        reason: "symlink",
      });

      // Remove the link entry explicitly, so the next commit drops it for sure.
      await repo.git(["update-index", "--force-remove", "--", "docs/link.md"]);
      await repo.commit({
        message: "changes",
        files: {
          "docs/a.md": doc("Alpha guide", "Alpha two."),
          "docs/b.md": doc("Bravo guide", "Bravo two."),
          "docs/new.md": doc("New guide", "Brand new."),
          "docs/moved/c.md": FILES["docs/c.md"] ?? "",
        },
        remove: ["docs/d.md", "docs/c.md"],
      });
      expect(await repo.git(["ls-tree", "HEAD", "docs/link.md"])).toBe("");
      const second = await run(runner);
      expect(second.freshness).toBe("incremental");
      expect(second.stats.analysed).toBe(3);
      expect(second.warnings.some((w) => w.path === "docs/link.md")).toBe(
        false,
      );

      const full = await run(runner, { refresh: "full" });
      expect(full.freshness).toBe("full");
      expect(results(second)).toEqual(results(full));
      expect(second.docs.map((d) => d.path)).toEqual([
        "docs/a.md",
        "docs/b.md",
        "docs/e.md",
        "docs/moved/c.md",
        "docs/new.md",
      ]);
    },
  );

  it(
    "does not take the shortcut when the settings change",
    { timeout: T },
    async () => {
      const { runner } = await makeRepo();
      await run(runner);
      const config = { ...CONFIG, exclude: ["docs/d.md"] };
      const changed = await run(runner, { config });
      expect(changed.freshness).toBe("full");
      expect(changed.docs.map((d) => d.path)).not.toContain("docs/d.md");
      const full = await run(runner, { config, refresh: "full" });
      expect(results(changed)).toEqual(results(full));
      // Product names are settings too.
      const named = await run(runner, { config, productNames: ["Kubernetes"] });
      expect(named.freshness).toBe("full");
    },
  );

  it(
    "falls back to a full listing when the base commit is unknown",
    { timeout: T },
    async () => {
      const { repo, runner } = await makeRepo();
      const first = await run(runner);
      const commit = await head(repo);
      const made = "e".repeat(40);
      for (const folder of ["manifests", "indexes"]) {
        const text = readFileSync(
          cacheDir(repo, folder, `${commit}.json`),
          "utf8",
        );
        const copy = text.replace(commit, made);
        writeFileSync(cacheDir(repo, folder, `${made}.json`), copy);
      }
      rmSync(cacheDir(repo, "indexes", `${commit}.json`));
      const cache = await openTestCache(runner);
      await writeCacheState(cache, { recent: [made], prunedAt: Date.now() });

      const second = await run(runner);
      expect(second.freshness).toBe("full");
      expect(results(second)).toEqual(results(first));
    },
  );

  it(
    "lists everything when the saved listing warnings were dropped (null)",
    { timeout: T },
    async () => {
      const { repo, runner } = await makeRepo();
      await run(runner);
      const base = await head(repo);
      const file = cacheDir(repo, "indexes", `${base}.json`);
      const saved = JSON.parse(readFileSync(file, "utf8")) as {
        data: { listingWarnings: unknown };
      };
      saved.data.listingWarnings = null;
      writeFileSync(file, JSON.stringify(saved));
      await repo.commit({
        message: "more",
        files: { "docs/new.md": doc("New guide", "Brand new.") },
      });
      const second = await run(runner);
      expect(second.freshness).toBe("full");
      const full = await run(runner, { refresh: "full" });
      expect(results(second)).toEqual(results(full));
    },
  );

  it(
    "lists everything when git cannot compare the two commits",
    { timeout: T },
    async () => {
      const { repo, runner } = await makeRepo();
      await run(runner);
      await repo.commit({
        message: "more",
        files: { "docs/new.md": doc("New guide", "Brand new.") },
      });
      let compared = 0;
      const failing: GitRunner = {
        ...runner,
        run: (command, args, options) => {
          if (command !== "diff-tree") {
            return runner.run(command, args, options);
          }
          compared += 1;
          return Promise.reject(
            new GitCommandError("diff-tree", "exit", "failed", {
              exitCode: 128,
            }),
          );
        },
      };
      const second = await run(failing);
      expect(compared).toBe(1);
      expect(second.freshness).toBe("full");
      expect(second.docs.map((d) => d.path)).toContain("docs/new.md");
    },
  );

  it(
    "passes on a git error that is not a failed command, instead of listing everything",
    { timeout: T },
    async () => {
      const { repo, runner } = await makeRepo();
      await run(runner);
      await repo.commit({
        message: "more",
        files: { "docs/new.md": doc("New guide", "Brand new.") },
      });
      const broken: GitRunner = {
        ...runner,
        run: (command, args, options) =>
          command === "diff-tree"
            ? Promise.reject(new Error("not a git command error"))
            : runner.run(command, args, options),
      };
      await expect(run(broken)).rejects.toThrow("not a git command error");
    },
  );

  it(
    "does not mix the manifest of one settings run with the saved index of another",
    { timeout: T },
    async () => {
      const { repo, runner } = await makeRepo({
        "docs/a.md": FILES["docs/a.md"] ?? "",
        "docs/b.md": FILES["docs/b.md"] ?? "",
        "docs/d.md": FILES["docs/d.md"] ?? "",
      });
      await run(runner);
      // Other settings (an extra exclude) at the same commit, with every doc
      // timing out: the manifest is rewritten for them, the saved index is not.
      // The entries go first, or the docs load from the cache and never time out.
      rmSync(cacheDir(repo, "blobs"), { recursive: true });
      const other = { ...CONFIG, exclude: ["docs/d.md"] };
      const slow = await run(runner, { config: other, timeLimitMs: 1 });
      expect(slow.warnings[0]).toMatchObject({ reason: "time-limit" });
      await repo.commit({
        message: "more",
        files: { "docs/new.md": doc("New guide", "Brand new.") },
      });
      const second = await run(runner);
      const full = await run(runner, { refresh: "full" });
      expect(second.docs.map((d) => d.path)).toContain("docs/d.md");
      expect(results(second)).toEqual(results(full));
    },
  );

  it(
    "saves nothing after a time-limit skip, and retries next time",
    { timeout: T },
    async () => {
      // One millisecond makes docs time out (the same value the build-index
      // tests use); two docs, as each time-out restarts the worker. A fast
      // machine can finish a doc inside that millisecond, and then its entry
      // is saved and reused. So the next run must analyse exactly the docs that
      // timed out, not always both.
      const { repo, runner } = await makeRepo({
        "docs/a.md": FILES["docs/a.md"] ?? "",
        "docs/b.md": FILES["docs/b.md"] ?? "",
      });
      const slow = await run(runner, { timeLimitMs: 1 });
      expect(slow.freshness).toBe("full");
      expect(slow.warnings[0]).toMatchObject({ reason: "time-limit" });
      const timedOut = timedOutPaths(slow);
      expect(timedOut.length).toBeGreaterThanOrEqual(1);
      expect(names(cacheDir(repo, "indexes"))).toEqual([]);
      const next = await run(runner);
      expect(next.freshness).not.toBe("unchanged");
      expect(next.stats.analysed).toBe(timedOut.length);
      for (const path of timedOut) {
        expect(next.docs.find((d) => d.path === path)?.outcome).toBe(
          "analysed",
        );
      }
      expect(names(cacheDir(repo, "indexes"))).toHaveLength(1);
    },
  );

  it(
    "refreshes and rewrites a damaged saved index",
    { timeout: T },
    async () => {
      const { repo, runner } = await makeRepo();
      const first = await run(runner);
      const commit = await head(repo);
      const file = cacheDir(repo, "indexes", `${commit}.json`);
      writeFileSync(file, '{"commit":"');
      const second = await run(runner);
      expect(second.freshness).not.toBe("unchanged");
      expect(results(second)).toEqual(results(first));
      const read = await readSavedIndex(
        await openTestCache(runner),
        commit,
        parseSavedIndex,
      );
      expect(read.kind).toBe("found");
      expect((await run(runner)).freshness).toBe("unchanged");
    },
  );

  it(
    "lists everything with refresh full, and checks the option",
    { timeout: T },
    async () => {
      const { runner } = await makeRepo();
      const first = await run(runner);
      const full = await run(runner, { refresh: "full" });
      expect(full.freshness).toBe("full");
      expect(results(full)).toEqual(results(first));
      expect(full.stats.analysed).toBe(0);

      const bad: Partial<BuildIndexOptions> = {};
      Reflect.set(bad, "refresh", "fast");
      await expect(run(runner, bad)).rejects.toThrow(
        'The refresh option must be "auto" or "full".',
      );
    },
  );
});

describe("buildIndex pruning", () => {
  async function commitVersion(repo: TestRepo, n: number): Promise<string> {
    return repo.commit({
      message: `v${String(n)}`,
      files: { "docs/a.md": doc("Alpha guide", `Version ${String(n)}.`) },
    });
  }

  async function setPrunedAt(
    runner: GitRunner,
    prunedAt: number,
  ): Promise<void> {
    const cache = await openTestCache(runner);
    const state = await readCacheState(cache);
    await writeCacheState(cache, { recent: state.recent, prunedAt });
  }

  it(
    "keeps the newest three commits when pruning is due",
    { timeout: T },
    async () => {
      const { repo, runner } = await makeRepo({
        "docs/a.md": doc("Alpha guide", "Version 1."),
        "docs/b.md": FILES["docs/b.md"] ?? "",
      });
      const commits = [await head(repo)];
      const firstRun = await run(runner);
      const v1 = firstRun.docs[0]?.blobId ?? "";
      for (const n of [2, 3]) {
        commits.push(await commitVersion(repo, n));
        const index = await run(runner);
        expect(index.pruned).toBeUndefined();
      }
      expect(names(cacheDir(repo, "manifests"))).toHaveLength(3);
      await setPrunedAt(runner, Date.now() - 2 * DAY);
      commits.push(await commitVersion(repo, 4));
      const last = await run(runner);
      expect(last.freshness).toBe("incremental");
      expect(last.pruned).toEqual({ manifests: 1, savedIndexes: 1, blobs: 1 });

      const kept = commits.slice(1);
      expect(names(cacheDir(repo, "manifests"))).toEqual(
        kept.map((c) => `${c}.json`).sort(),
      );
      expect(names(cacheDir(repo, "indexes"))).toEqual(
        kept.map((c) => `${c}.json`).sort(),
      );
      const entry = (id: string): string =>
        cacheDir(repo, "blobs", id.slice(0, 2), `${id}.json`);
      expect(existsSync(entry(v1))).toBe(false);
      for (const commit of kept) {
        const manifest = await repo.git(["ls-tree", commit, "docs/a.md"]);
        const id = manifest.split(/\s+/)[2] ?? "";
        expect(existsSync(entry(id)), commit).toBe(true);
      }
      const b = (await repo.git(["rev-parse", "HEAD:docs/b.md"])).trim();
      expect(existsSync(entry(b))).toBe(true);
      const state = await readCacheState(await openTestCache(runner));
      expect(state.recent).toEqual([...kept].reverse());
      expect(Date.now() - (state.prunedAt ?? 0)).toBeLessThan(DAY);
    },
  );

  it(
    "does not prune within a day, and prunes when the clock went back",
    { timeout: T },
    async () => {
      const { repo, runner } = await makeRepo({
        "docs/a.md": doc("Alpha guide", "Version 1."),
      });
      expect((await run(runner)).pruned).toBeDefined();
      for (const n of [2, 3]) {
        await setPrunedAt(runner, Date.now() - 60 * 60 * 1000);
        await commitVersion(repo, n);
        expect((await run(runner)).pruned).toBeUndefined();
      }
      expect(names(cacheDir(repo, "manifests"))).toHaveLength(3);
      await setPrunedAt(runner, Date.now() - 60 * 60 * 1000);
      await commitVersion(repo, 4);
      expect((await run(runner)).pruned).toBeUndefined();
      // Nothing deleted: four manifests, though only three are remembered.
      expect(names(cacheDir(repo, "manifests"))).toHaveLength(4);

      await setPrunedAt(runner, Date.now() + DAY);
      await commitVersion(repo, 5);
      const pruned = (await run(runner)).pruned;
      expect(pruned?.manifests).toBe(2);
      expect(names(cacheDir(repo, "manifests"))).toHaveLength(3);
    },
  );
});
