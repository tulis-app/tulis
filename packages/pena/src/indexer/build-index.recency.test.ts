import { cloneTestRepo, createTestRepo, type TestRepo } from "@tulis/testkit";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { createCacheKey } from "../cache/cache-key.js";
import { findCacheLocation } from "../cache/cache-location.js";
import { openCache } from "../cache/open-cache.js";
import { readSavedIndex } from "../cache/saved-indexes.js";
import { loadProdCopy } from "../checker/prod-copy.js";
import { DEFAULT_CONFIG } from "../config/config-defaults.js";
import type { TulisConfig } from "../config/config-types.js";
import { findGit, type GitExecutable } from "../git/find-git.js";
import { createGitRunner, type GitRunner } from "../git/git-runner.js";
import { buildIndex, type BuiltIndex } from "./build-index.js";
import { parseSavedIndex } from "./saved-index.js";

interface Hooks {
  failAnalyse: boolean;
  failClose: boolean;
  /** Runs before each analysis, so a test can wait for something first. */
  beforeAnalyse: (() => Promise<void>) | undefined;
  /** Runs when the analyser is closed. */
  onClose: (() => void) | undefined;
}

const hooks = vi.hoisted((): Hooks => ({
  failAnalyse: false,
  failClose: false,
  beforeAnalyse: undefined,
  onClose: undefined,
}));

// Wraps the real analyser so a test can make it fail; off by default.
vi.mock("./doc-analyser.js", async (importOriginal) => {
  const original = await importOriginal<typeof import("./doc-analyser.js")>();
  return {
    ...original,
    createDocAnalyser: (
      options: Parameters<typeof original.createDocAnalyser>[0],
    ) => {
      const real = original.createDocAnalyser(options);
      return {
        analyse: async (text: string, syntax: "markdown" | "mdx") => {
          await hooks.beforeAnalyse?.();
          if (hooks.failAnalyse) throw new Error("analyse failed");
          return await real.analyse(text, syntax);
        },
        close: async () => {
          hooks.onClose?.();
          await real.close();
          if (hooks.failClose) throw new Error("close failed");
        },
      };
    },
  };
});

// Each test indexes a real repo through worker threads: 60 seconds each.
const T = 60_000;

const CONFIG: TulisConfig = {
  ...DEFAULT_CONFIG,
  include: ["docs/**/*.md"],
  docTypes: { frontmatterKey: "type", rules: [] },
};

function when(day: number): Date {
  return new Date(Date.UTC(2026, 0, 1 + day));
}

function page(title: string): string {
  return `# ${title}\n\nYou log in with Kubernetes.\n`;
}

let git: GitExecutable;
let repos: TestRepo[] = [];

beforeAll(async () => {
  git = await findGit();
});

afterEach(() => {
  hooks.failAnalyse = false;
  hooks.failClose = false;
  hooks.beforeAnalyse = undefined;
  hooks.onClose = undefined;
  for (const repo of repos) repo.cleanup();
  repos = [];
});

async function newRepo(): Promise<TestRepo> {
  const repo = await createTestRepo();
  repos.push(repo);
  return repo;
}

function indexOf(
  repo: TestRepo,
  config: TulisConfig = CONFIG,
  extra: { refresh?: "auto" | "full" } = {},
): Promise<BuiltIndex> {
  return buildIndex({
    runner: createGitRunner(git, repo.dir),
    config,
    groups: [],
    workers: 1,
    ...extra,
  });
}

function weightOf(index: BuiltIndex, path: string): number | undefined {
  return index.docs.find((doc) => doc.path === path)?.weight;
}

function sentenceCount(index: BuiltIndex) {
  return index.counts.repo.dimensions.get("heading.case.h1")?.get("sentence");
}

/** docs/old.md last changed on day 0, docs/new.md on day 730 (the prod commit). */
async function twoAges(): Promise<TestRepo> {
  const repo = await newRepo();
  await repo.commit({
    message: "one",
    files: { "docs/old.md": page("Old guide") },
    date: when(0),
  });
  await repo.commit({
    message: "two",
    files: { "docs/new.md": page("New guide") },
    date: when(730),
  });
  return repo;
}

describe("buildIndex recency", () => {
  it(
    "weights docs by when they last changed and counts them that way",
    { timeout: T },
    async () => {
      const index = await indexOf(await twoAges());
      expect(index.recency).toEqual({
        kind: "weighted",
        halfLifeDays: DEFAULT_CONFIG.tuning.recencyHalfLifeDays,
        complete: true,
      });
      expect(weightOf(index, "docs/new.md")).toBeCloseTo(1);
      expect(weightOf(index, "docs/old.md")).toBeCloseTo(0.5);
      const count = sentenceCount(index);
      expect(count?.observations).toBe(2);
      expect(count?.docs).toBe(2);
      expect(count?.weight).toBeCloseTo(1.5);
    },
  );

  it(
    "gives every doc weight 1 in a shallow clone",
    { timeout: T },
    async () => {
      const source = await twoAges();
      const clone = await cloneTestRepo(source, { depth: 1 });
      repos.push(clone);
      const index = await indexOf(clone);
      expect(index.recency).toEqual({ kind: "equal", reason: "shallow-clone" });
      expect(index.docs.map((doc) => doc.weight)).toEqual([1, 1]);
      expect(sentenceCount(index)?.weight).toBe(2);
    },
  );

  it(
    "gives every doc weight 1 when the history has one commit",
    { timeout: T },
    async () => {
      const repo = await newRepo();
      await repo.commit({
        message: "one",
        files: { "docs/a.md": page("Alpha guide") },
        date: when(0),
      });
      const index = await indexOf(repo);
      expect(index.recency).toEqual({ kind: "equal", reason: "no-history" });
      expect(weightOf(index, "docs/a.md")).toBe(1);
    },
  );

  it(
    "answers from the saved index with its recency and weights, and rebuilds when the half-life changes",
    { timeout: T },
    async () => {
      const repo = await twoAges();
      const first = await indexOf(repo);
      expect(first.freshness).not.toBe("unchanged");
      const again = await indexOf(repo);
      expect(again.freshness).toBe("unchanged");
      expect(again.recency).toEqual(first.recency);
      expect(again.docs).toEqual(first.docs);
      expect(sentenceCount(again)?.weight).toBeCloseTo(1.5);

      const shorter: TulisConfig = {
        ...CONFIG,
        tuning: { ...CONFIG.tuning, recencyHalfLifeDays: 365 },
      };
      const changed = await indexOf(repo, shorter);
      expect(changed.freshness).not.toBe("unchanged");
      expect(changed.recency).toMatchObject({ halfLifeDays: 365 });
      // The old doc is 730 days old: two half-lives.
      expect(weightOf(changed, "docs/old.md")).toBeCloseTo(0.25);
      expect(sentenceCount(changed)?.weight).toBeCloseTo(1.25);
    },
  );

  it(
    "rebuilds the counts after a shallow clone is made complete at the same commit",
    { timeout: T },
    async () => {
      const source = await twoAges();
      const clone = await cloneTestRepo(source, { depth: 1 });
      repos.push(clone);
      const shallow = await indexOf(clone);
      expect(shallow.recency).toEqual({
        kind: "equal",
        reason: "shallow-clone",
      });
      expect((await indexOf(clone)).freshness).toBe("unchanged");

      await clone.git(["fetch", "--unshallow"]);
      const full = await indexOf(clone);
      expect(full.prod.commit).toBe(shallow.prod.commit);
      expect(full.freshness).not.toBe("unchanged");
      expect(full.recency).toMatchObject({ kind: "weighted" });
      expect(weightOf(full, "docs/old.md")).toBeCloseTo(0.5);
    },
  );

  it(
    "does not reuse a full clone's saved index once the clone is shallow",
    { timeout: T },
    async () => {
      const source = await twoAges();
      const clone = await cloneTestRepo(source);
      repos.push(clone);
      const full = await indexOf(clone);
      expect(full.recency).toMatchObject({ kind: "weighted" });
      expect((await indexOf(clone)).freshness).toBe("unchanged");

      await clone.git(["fetch", "--depth=1", "origin"]);
      const shallow = await indexOf(clone);
      expect(shallow.prod.commit).toBe(full.prod.commit);
      expect(shallow.freshness).not.toBe("unchanged");
      expect(shallow.recency).toEqual({
        kind: "equal",
        reason: "shallow-clone",
      });
    },
  );

  it(
    "recomputes the other docs against the new prod date after a refresh",
    { timeout: T },
    async () => {
      const repo = await newRepo();
      await repo.commit({
        message: "one",
        files: {
          "docs/a.md": page("Alpha guide"),
          "docs/b.md": page("Bravo guide"),
        },
        date: when(0),
      });
      await repo.commit({
        message: "two",
        files: { "notes.txt": "x\n" },
        date: when(365),
      });
      const before = await indexOf(repo);
      expect(weightOf(before, "docs/a.md")).toBeCloseTo(0.5 ** 0.5);

      await repo.commit({
        message: "three",
        files: { "docs/a.md": page("Alpha guide again") },
        date: when(730),
      });
      const after = await indexOf(repo);
      expect(after.freshness).toBe("incremental");
      expect(weightOf(after, "docs/a.md")).toBeCloseTo(1);
      expect(weightOf(after, "docs/b.md")).toBeCloseTo(0.5);
    },
  );

  it(
    "saves the recency and weights, and the saved copy reads back",
    { timeout: T },
    async () => {
      const repo = await twoAges();
      const index = await indexOf(repo);
      const runner = createGitRunner(git, repo.dir);
      const cache = await openCache(
        await findCacheLocation(runner),
        createCacheKey([]),
      );
      const saved = await readSavedIndex(
        cache,
        index.prod.commit,
        parseSavedIndex,
      );
      if (saved.kind !== "found") {
        throw new Error("The index was not saved.");
      }
      expect(saved.value.recency).toEqual(index.recency);
      expect(saved.value.docs.map((doc) => doc.weight)).toEqual(
        index.docs.map((doc) => doc.weight),
      );
    },
  );

  it(
    "gives the page's prod copy the weight of its index entry",
    { timeout: T },
    async () => {
      const repo = await twoAges();
      const index = await indexOf(repo);
      const runner = createGitRunner(git, repo.dir);
      const cache = await openCache(
        await findCacheLocation(runner),
        createCacheKey([]),
      );
      const result = await loadProdCopy({
        index,
        cache,
        runner,
        config: CONFIG,
        groups: [],
        path: "docs/old.md",
      });
      if (result.kind !== "found") {
        throw new Error("The page has no prod copy.");
      }
      expect(result.copy.weight).toBeCloseTo(0.5);
      expect(result.copy.weight).toBe(weightOf(index, "docs/old.md"));
    },
  );

  describe("when git cannot give the dates", () => {
    /** A runner that fails the one command the dates need. */
    function failing(
      repo: TestRepo,
      fails: (command: string, args: readonly string[]) => boolean,
    ): GitRunner {
      const real = createGitRunner(git, repo.dir);
      return {
        ...real,
        run: (command, args, options) =>
          fails(command, args)
            ? Promise.reject(new Error("git failed"))
            : real.run(command, args, options),
      };
    }

    async function savedIndexOf(
      repo: TestRepo,
      commit: string,
    ): Promise<string> {
      const runner = createGitRunner(git, repo.dir);
      const cache = await openCache(
        await findCacheLocation(runner),
        createCacheKey([]),
      );
      return (await readSavedIndex(cache, commit, parseSavedIndex)).kind;
    }

    async function expectRetried(
      repo: TestRepo,
      broken: BuiltIndex,
    ): Promise<void> {
      expect(broken.recency).toEqual({ kind: "equal", reason: "unavailable" });
      expect(broken.docs.map((doc) => doc.weight)).toEqual([1, 1]);
      expect(await savedIndexOf(repo, broken.prod.commit)).toBe("missing");
      // The next run, with a working git, reads the dates instead of reusing
      // equal weights.
      const next = await indexOf(repo);
      expect(next.freshness).not.toBe("unchanged");
      expect(next.recency).toMatchObject({ kind: "weighted" });
      expect(weightOf(next, "docs/old.md")).toBeCloseTo(0.5);
    }

    it(
      "does not save an index when the clone kind could not be read",
      { timeout: T },
      async () => {
        const repo = await twoAges();
        const broken = await buildIndex({
          runner: failing(
            repo,
            (command, args) =>
              command === "rev-parse" &&
              args.includes("--is-shallow-repository"),
          ),
          config: CONFIG,
          groups: [],
          workers: 1,
        });
        await expectRetried(repo, broken);
      },
    );

    it(
      "does not save an index when git fails while reading the dates",
      { timeout: T },
      async () => {
        const repo = await twoAges();
        const broken = await buildIndex({
          runner: failing(
            repo,
            (command, args) =>
              command === "log" && args.includes("--format=%cI"),
          ),
          config: CONFIG,
          groups: [],
          workers: 1,
        });
        await expectRetried(repo, broken);
      },
    );

    it(
      "does not reuse a saved index when the clone kind could not be read",
      { timeout: T },
      async () => {
        const repo = await twoAges();
        const first = await indexOf(repo);
        expect((await indexOf(repo)).freshness).toBe("unchanged");
        const again = await buildIndex({
          runner: failing(
            repo,
            (command, args) =>
              command === "rev-parse" &&
              args.includes("--is-shallow-repository"),
          ),
          config: CONFIG,
          groups: [],
          workers: 1,
        });
        expect(again.prod.commit).toBe(first.prod.commit);
        expect(again.freshness).not.toBe("unchanged");
        expect(again.recency).toEqual({ kind: "equal", reason: "unavailable" });
      },
    );
  });

  describe("while the date read's git process is still running", () => {
    /**
     * A runner whose `git log` children exit only 300 ms after the analyser is
     * closed, and a hook that holds the analysis until one has started. A build
     * that settles without waiting for the date read then settles while a child
     * is still running.
     */
    async function slowLogs(): Promise<{
      runner: GitRunner;
      logs: { exited: boolean }[];
    }> {
      const repo = await twoAges();
      const real = createGitRunner(git, repo.dir);
      const logs: { exited: boolean }[] = [];
      let release = (): void => undefined;
      const released = new Promise<void>((resolve) => {
        release = resolve;
      });
      const runner: GitRunner = {
        ...real,
        start: (command, args, options) => {
          const child = real.start(command, args, options);
          if (command !== "log") return child;
          const record = { exited: false };
          logs.push(record);
          return {
            ...child,
            exited: child.exited.then(async (exit) => {
              await released;
              record.exited = true;
              return exit;
            }),
          };
        },
      };
      hooks.onClose = () => {
        setTimeout(release, 300);
      };
      hooks.beforeAnalyse = async () => {
        for (let i = 0; i < 400 && logs.length === 0; i++) {
          await new Promise((resolve) => setTimeout(resolve, 5));
        }
      };
      return { runner, logs };
    }

    it(
      "waits for it before rejecting with the real error",
      { timeout: T },
      async () => {
        const { runner, logs } = await slowLogs();
        hooks.failAnalyse = true;
        await expect(
          buildIndex({ runner, config: CONFIG, groups: [], workers: 1 }),
        ).rejects.toThrow("analyse failed");
        expect(logs.length).toBeGreaterThan(0);
        expect(logs.every((log) => log.exited)).toBe(true);
      },
    );

    it(
      "waits for it before rejecting with a close failure",
      { timeout: T },
      async () => {
        const { runner, logs } = await slowLogs();
        hooks.failClose = true;
        await expect(
          buildIndex({ runner, config: CONFIG, groups: [], workers: 1 }),
        ).rejects.toThrow("close failed");
        expect(logs.length).toBeGreaterThan(0);
        expect(logs.every((log) => log.exited)).toBe(true);
      },
    );
  });

  it("rejects a bad date read limit before git runs", async () => {
    const repo = await newRepo();
    await repo.commit({ message: "one", files: { "docs/a.md": page("A") } });
    const real = createGitRunner(git, repo.dir);
    let calls = 0;
    const counting: GitRunner = {
      ...real,
      run: (command, args, options) => {
        calls += 1;
        return real.run(command, args, options);
      },
    };
    for (const limit of [0, 1.5, Number.NaN]) {
      await expect(
        buildIndex({
          runner: counting,
          config: CONFIG,
          groups: [],
          workers: 1,
          recencyTimeLimitMs: limit,
        }),
      ).rejects.toThrow(Error);
    }
    expect(calls).toBe(0);
  });

  it(
    "passes the date read limit on to the date reader",
    { timeout: T },
    async () => {
      const repo = await twoAges();
      const real = createGitRunner(git, repo.dir);
      const limits: (number | undefined)[] = [];
      const spying: GitRunner = {
        ...real,
        run: (command, args, options) => {
          // The date reader's parent check is the only call that carries its limit.
          if (command === "rev-parse" && args.some((a) => a.endsWith("^@"))) {
            limits.push(options?.timeoutMs);
          }
          return real.run(command, args, options);
        },
      };
      await buildIndex({
        runner: spying,
        config: CONFIG,
        groups: [],
        workers: 1,
        recencyTimeLimitMs: 54_321,
      });
      expect(limits).toEqual([54_321]);
    },
  );
});
