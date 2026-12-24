import {
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { createTestRepo, type TestRepo } from "@tulis/testkit";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_CONFIG } from "../config/config-defaults.js";
import { findGit } from "../git/find-git.js";
import { createGitRunner } from "../git/git-runner.js";
import { buildIndex } from "../indexer/build-index.js";
import { writeFileAtomic } from "../paths/safe-file.js";
import { recordStats } from "../stats/stats-file.js";
import { createTempFolders } from "../test-support/temp-folders.js";
import { CacheError } from "./cache-error.js";
import { createCacheKey } from "./cache-key.js";
import { findCacheLocation } from "./cache-location.js";
import { clearSavedData } from "./clear-saved-data.js";
import { openCache } from "./open-cache.js";
import { writePendingGroups } from "./pending-state.js";

const hooks = vi.hoisted(() => {
  /** Run once, just before the next temp file is renamed into place. */
  const beforeRename: (() => Promise<unknown>)[] = [];
  return {
    beforeRename,
    /** Error codes of the renames that failed. */
    renameFailures: [] as unknown[],
    folderNotEmpty: 0,
    /** Refusals still to give, and tries seen, for each locked call. */
    locked: { lstat: 0, unlink: 0, rmdir: 0 },
    tries: { lstat: 0, unlink: 0, rmdir: 0 },
  };
});

// Lets a test act as another program holding the stats or their folder open.
vi.mock("node:fs/promises", async (importOriginal) => {
  const original = await importOriginal<typeof import("node:fs/promises")>();
  const refuse = (call: keyof typeof hooks.locked, path: unknown): void => {
    const name = call === "rmdir" ? "tulis" : "stats.json";
    if (!String(path).endsWith(name)) return;
    hooks.tries[call] += 1;
    if (hooks.locked[call] > 0) {
      hooks.locked[call] -= 1;
      throw Object.assign(new Error("locked"), { code: "EPERM" });
    }
  };
  return {
    ...original,
    lstat: async (path: string) => {
      refuse("lstat", path);
      return original.lstat(path);
    },
    unlink: async (path: string) => {
      refuse("unlink", path);
      await original.unlink(path);
    },
    rmdir: async (path: string) => {
      refuse("rmdir", path);
      await original.rmdir(path);
    },
    rename: async (from: string, to: string) => {
      await hooks.beforeRename.shift()?.();
      try {
        await original.rename(from, to);
      } catch (error) {
        hooks.renameFailures.push(
          error instanceof Error && "code" in error ? error.code : error,
        );
        throw error;
      }
    },
  };
});

// Lets a test act as another process adding a file during a removal.
vi.mock("../paths/safe-file.js", async (importOriginal) => {
  const original =
    await importOriginal<typeof import("../paths/safe-file.js")>();
  return {
    ...original,
    removeFolderTree: async (root: string, path: readonly string[]) => {
      if (hooks.folderNotEmpty > 0) {
        hooks.folderNotEmpty -= 1;
        throw Object.assign(new Error("not empty"), { code: "ENOTEMPTY" });
      }
      await original.removeFolderTree(root, path);
    },
  };
});

const isWindows = process.platform === "win32";
const temp = createTempFolders("tulis-clear-");
const repos: TestRepo[] = [];

afterEach(() => {
  hooks.folderNotEmpty = 0;
  hooks.beforeRename.length = 0;
  hooks.renameFailures.length = 0;
  hooks.locked = { lstat: 0, unlink: 0, rmdir: 0 };
  hooks.tries = { lstat: 0, unlink: 0, rmdir: 0 };
  for (const repo of repos.splice(0)) repo.cleanup();
  temp.removeAll();
});

const NOTHING = { cache: false, stats: false, statsKept: false };
const CACHE_FILE = "tulis/cache/blobs/ab/entry.json";
const PENDING = "tulis/pending.json";
const STATS = "tulis/stats.json";

function write(root: string, path: string, text = "{}"): void {
  mkdirSync(dirname(join(root, path)), { recursive: true });
  writeFileSync(join(root, path), text);
}

function folder(...paths: string[]): string {
  const root = temp.make();
  for (const path of paths) write(root, path);
  return root;
}

function clear(root: string, stats = false) {
  return clearSavedData({ gitCommonDir: root }, { stats });
}

/** Every path below `root` with its content, links not followed. */
function snapshot(root: string, skip?: string): Record<string, string> {
  const found: Record<string, string> = {};
  const walk = (relative: string): void => {
    for (const name of readdirSync(join(root, relative))) {
      const path = relative === "" ? name : `${relative}/${name}`;
      if (path === skip) continue;
      const info = lstatSync(join(root, path));
      if (info.isDirectory()) {
        found[path] = "folder";
        walk(path);
      } else {
        found[path] = info.isFile()
          ? readFileSync(join(root, path), "base64")
          : "link";
      }
    }
  };
  walk("");
  return found;
}

describe("clearSavedData", () => {
  it.each([CACHE_FILE, PENDING])("removes %s alone", async (path) => {
    const root = folder(path);
    expect(await clear(root)).toEqual({ ...NOTHING, cache: true });
    expect(existsSync(join(root, "tulis"))).toBe(false);
  });

  it("keeps the stats by default, byte for byte", async () => {
    const root = folder(CACHE_FILE, PENDING);
    const bytes = Buffer.from([0xff, 0x0d, 0x0a, 0x00]);
    writeFileSync(join(root, STATS), bytes);
    expect(await clear(root)).toEqual({
      cache: true,
      stats: false,
      statsKept: true,
    });
    expect(readdirSync(join(root, "tulis"))).toEqual(["stats.json"]);
    expect(readFileSync(join(root, STATS))).toEqual(bytes);
  });

  it("removes the stats alone when asked", async () => {
    const root = folder(STATS);
    expect(await clear(root, true)).toEqual({ ...NOTHING, stats: true });
    expect(existsSync(join(root, "tulis"))).toBe(false);
  });

  it("removes everything, and a second run finds nothing", async () => {
    const root = folder(CACHE_FILE, PENDING, STATS);
    expect(await clear(root, true)).toEqual({
      cache: true,
      stats: true,
      statsKept: false,
    });
    expect(existsSync(join(root, "tulis"))).toBe(false);
    expect(await clear(root, true)).toEqual(NOTHING);
    expect(await clear(root)).toEqual(NOTHING);
  });

  it.each(["not json", '{"version": 999, "other": true}'])(
    "removes stats holding %j",
    async (text) => {
      const root = temp.make();
      write(root, STATS, text);
      expect(await clear(root, true)).toEqual({ ...NOTHING, stats: true });
      expect(existsSync(join(root, STATS))).toBe(false);
    },
  );

  it("keeps other files and their folder", async () => {
    const root = folder(CACHE_FILE, PENDING, STATS, "tulis/notes.txt");
    await clear(root, true);
    expect(readdirSync(join(root, "tulis"))).toEqual(["notes.txt"]);
  });

  it("tries again when a file appears during removal", async () => {
    const root = folder(CACHE_FILE);
    hooks.folderNotEmpty = 1;
    expect(await clear(root)).toEqual({ ...NOTHING, cache: true });
    expect(existsSync(join(root, "tulis"))).toBe(false);
  });

  it("tries again while the stats are locked", async () => {
    const root = folder(STATS);
    hooks.locked.unlink = 1;
    expect(await clear(root, true)).toEqual({ ...NOTHING, stats: true });
    expect(hooks.tries.unlink).toBe(2);
    expect(existsSync(join(root, "tulis"))).toBe(false);
  });

  it("gives up on stats that stay locked", async () => {
    const root = folder(STATS);
    hooks.locked.unlink = Infinity;
    await expect(clear(root, true)).rejects.toMatchObject({
      name: "CacheError",
      problem: "unreadable",
    });
    expect(hooks.tries.unlink).toBe(4);
    expect(existsSync(join(root, STATS))).toBe(true);
  });

  it("tries again while the empty folder is locked", async () => {
    const root = folder(STATS);
    hooks.locked.rmdir = 1;
    await clear(root, true);
    expect(hooks.tries.rmdir).toBe(2);
    expect(existsSync(join(root, "tulis"))).toBe(false);
  });

  it("gives up on an empty folder that stays locked", async () => {
    const root = folder(STATS);
    hooks.locked.rmdir = Infinity;
    await expect(clear(root, true)).rejects.toMatchObject({
      name: "CacheError",
      problem: "unreadable",
    });
    expect(hooks.tries.rmdir).toBe(4);
    expect(readdirSync(join(root, "tulis"))).toEqual([]);
  });

  it("tries again while looking for locked stats", async () => {
    const root = folder(STATS);
    hooks.locked.lstat = 1;
    expect(await clear(root)).toEqual({ ...NOTHING, statsKept: true });
    expect(hooks.tries.lstat).toBe(2);
  });

  it("works when two runs overlap", async () => {
    const root = folder(CACHE_FILE, PENDING, STATS);
    await Promise.all([clear(root, true), clear(root, true)]);
    expect(existsSync(join(root, "tulis"))).toBe(false);
  });
});

const HEX = "0123456789abcdef";
const TEMP = `tulis/.tulis-write-${HEX}.tmp`;

describe("clearSavedData and leftover temp files", () => {
  it.each([false, true])(
    "removes them and counts them as cache, with stats %s",
    async (stats) => {
      const root = folder(TEMP, "tulis/.tulis-write-ffffffffffffffff.tmp");
      expect(await clear(root, stats)).toEqual({ ...NOTHING, cache: true });
      expect(existsSync(join(root, "tulis"))).toBe(false);
    },
  );

  it("keeps the stats when they should stay", async () => {
    const root = folder(TEMP, STATS);
    expect(await clear(root)).toEqual({
      cache: true,
      stats: false,
      statsKept: true,
    });
    expect(readdirSync(join(root, "tulis"))).toEqual(["stats.json"]);
  });

  it("removes one that a writer makes", async () => {
    const root = folder("tulis/notes.txt");
    let made: string[] = [];
    hooks.beforeRename.push(async () => {
      made = readdirSync(join(root, "tulis")).filter((n) => n !== "notes.txt");
      expect(await clear(root)).toEqual({ ...NOTHING, cache: true });
    });
    await writeFileAtomic(join(root, "tulis"), "out", "x", 0o644).catch(
      () => undefined,
    );
    expect(made).toHaveLength(1);
    expect(hooks.renameFailures).toEqual(["ENOENT"]);
  });

  it.each([
    ".tulis-write-xyz.tmp",
    `.tulis-write-${HEX.slice(1)}.tmp`,
    `.tulis-write-${HEX}0.tmp`,
    `.tulis-write-${HEX.toUpperCase()}.tmp`,
    `.tulis-write-${HEX}.tmp.bak`,
    `.tulis-write-${HEX}.TMP`,
    `x.tulis-write-${HEX}.tmp`,
    `tulis-write-${HEX}.tmp`,
  ])("leaves %s", async (name) => {
    const root = folder(`tulis/${name}`);
    expect(await clear(root, true)).toEqual(NOTHING);
    expect(readdirSync(join(root, "tulis"))).toEqual([name]);
  });

  it("leaves one in a folder below the saved folder", async () => {
    const path = `tulis/other/.tulis-write-${HEX}.tmp`;
    const root = folder(path);
    expect(await clear(root, true)).toEqual(NOTHING);
    expect(existsSync(join(root, path))).toBe(true);
  });

  it("leaves a folder of that name, without failing", async () => {
    const root = folder(`${TEMP}/keep.txt`, PENDING);
    expect(await clear(root, true)).toEqual({ ...NOTHING, cache: true });
    expect(existsSync(join(root, TEMP, "keep.txt"))).toBe(true);
  });

  it("leaves a folder link of that name and its target", async () => {
    const root = folder(PENDING);
    const outside = folder("keep.txt");
    symlinkSync(outside, join(root, TEMP), "junction");
    const before = snapshot(outside);
    expect(await clear(root, true)).toEqual({ ...NOTHING, cache: true });
    expect(lstatSync(join(root, TEMP)).isSymbolicLink()).toBe(true);
    expect(snapshot(outside)).toEqual(before);
  });

  it.skipIf(isWindows)(
    "leaves a file link of that name and its target",
    async () => {
      const root = folder(PENDING);
      const target = join(folder("keep.txt"), "keep.txt");
      symlinkSync(target, join(root, TEMP));
      expect(await clear(root, true)).toEqual({ ...NOTHING, cache: true });
      expect(lstatSync(join(root, TEMP)).isSymbolicLink()).toBe(true);
      expect(readFileSync(target, "utf8")).toBe("{}");
    },
  );
});

describe("a write while the saved data is cleared", () => {
  it("still saves the suggested words", async () => {
    const root = temp.make();
    const cache = await openCache({ gitCommonDir: root }, createCacheKey([]));
    hooks.beforeRename.push(() => clear(root, true));
    await writePendingGroups(cache, { groups: [], overLimit: 0 });
    expect(hooks.renameFailures).toEqual(["ENOENT"]);
    expect(readdirSync(join(root, "tulis"))).toEqual(["pending.json"]);
  });

  it("still saves the stats", async () => {
    const root = folder(PENDING);
    const location = { gitCommonDir: root };
    hooks.beforeRename.push(() => clear(root, true));
    expect(
      await recordStats({
        location,
        seeds: [],
        day: "2026-01-01",
        event: { kind: "fix-preview" },
      }),
    ).toBe("saved");
    expect(hooks.renameFailures).toEqual(["ENOENT"]);
    expect(readdirSync(join(root, "tulis"))).toEqual(["stats.json"]);
  });
});

describe("clearSavedData and links", () => {
  /** A folder outside holding what a link could point at. */
  function makeOutside(): string {
    return folder("cache/keep.json", "pending.json", "stats.json");
  }

  async function expectRefused(root: string): Promise<void> {
    const failure = clear(root, true);
    await expect(failure).rejects.toThrow(CacheError);
    await expect(failure).rejects.toMatchObject({
      problem: "not-a-real-folder",
    });
  }

  it.each(["tulis", "tulis/cache", PENDING, STATS])(
    "refuses a folder link at %s",
    async (path) => {
      const root = temp.make();
      const outside = makeOutside();
      mkdirSync(dirname(join(root, path)), { recursive: true });
      symlinkSync(outside, join(root, path), "junction");
      // Control: the outside files can be reached through the link.
      expect(existsSync(join(root, path, "pending.json"))).toBe(true);
      const before = snapshot(outside);
      await expectRefused(root);
      expect(snapshot(outside)).toEqual(before);
      expect(lstatSync(join(root, path)).isSymbolicLink()).toBe(true);
    },
  );

  it("refuses a stats link even when the stats are to be kept", async () => {
    const root = folder("tulis/notes.txt");
    symlinkSync(makeOutside(), join(root, STATS), "junction");
    await expect(clear(root)).rejects.toThrow(CacheError);
  });

  it.skipIf(isWindows).each([PENDING, STATS])(
    "refuses a file link at %s",
    async (path) => {
      const root = folder("tulis/notes.txt");
      const outside = makeOutside();
      symlinkSync(join(outside, "stats.json"), join(root, path));
      await expectRefused(root);
      expect(readFileSync(join(outside, "stats.json"), "utf8")).toBe("{}");
      expect(lstatSync(join(root, path)).isSymbolicLink()).toBe(true);
    },
  );

  it("removes a link inside the cache as a link", async () => {
    const root = folder(CACHE_FILE);
    const outside = makeOutside();
    symlinkSync(outside, join(root, "tulis/cache/link"), "junction");
    const before = snapshot(outside);
    expect(await clear(root)).toEqual({ ...NOTHING, cache: true });
    expect(existsSync(join(root, "tulis"))).toBe(false);
    expect(snapshot(outside)).toEqual(before);
  });
});

async function newRepo(): Promise<TestRepo> {
  const repo = await createTestRepo();
  repos.push(repo);
  await repo.commit({
    message: "docs",
    files: {
      "docs/a.md": "# Install the agent\n\nYou sign in with Kubernetes.\n",
      "docs/b.md": "# Upgrade the agent\n\nYou log in with Kubernetes.\n",
      ".tulis/config.yaml": "version: 1\n",
    },
  });
  return repo;
}

describe("clearSavedData in a repo", () => {
  it(
    "changes nothing else in the git folder or in .tulis",
    { timeout: 30_000 },
    async () => {
      const repo = await newRepo();
      const location = await findCacheLocation(
        createGitRunner(await findGit(), repo.dir),
      );
      const root = location.gitCommonDir;
      for (const path of [CACHE_FILE, PENDING, STATS]) write(root, path);
      const gitBefore = snapshot(root, "tulis");
      const teamBefore = snapshot(join(repo.dir, ".tulis"));
      await clearSavedData(location, { stats: true });
      expect(snapshot(root, "tulis")).toEqual(gitBefore);
      expect(snapshot(join(repo.dir, ".tulis"))).toEqual(teamBefore);
      expect(existsSync(join(root, "tulis"))).toBe(false);
    },
  );

  it(
    "clears the shared data from a second worktree",
    { timeout: 30_000 },
    async () => {
      const repo = await newRepo();
      const worktree = join(temp.make(), "wt");
      await repo.git(["worktree", "add", "-q", "-b", "other", worktree]);
      const git = await findGit();
      const main = await findCacheLocation(createGitRunner(git, repo.dir));
      write(main.gitCommonDir, CACHE_FILE);
      const linked = await findCacheLocation(createGitRunner(git, worktree));
      expect(await clearSavedData(linked, { stats: false })).toEqual({
        ...NOTHING,
        cache: true,
      });
      expect(existsSync(join(main.gitCommonDir, "tulis"))).toBe(false);
    },
  );

  it(
    "leaves an index built afterwards equal to the one before",
    { timeout: 60_000 },
    async () => {
      const repo = await newRepo();
      const runner = createGitRunner(await findGit(), repo.dir);
      const build = async () => {
        const { docs, counts, templates, properNouns, cacheRebuilt } =
          await buildIndex({
            runner,
            config: DEFAULT_CONFIG,
            groups: [],
            workers: 1,
          });
        return {
          cacheRebuilt,
          index: { docs, counts, templates, properNouns },
        };
      };
      const before = await build();
      const location = await findCacheLocation(runner);
      expect(await clearSavedData(location, { stats: false })).toMatchObject({
        cache: true,
      });
      const after = await build();
      // A rebuilt cache shows that nothing saved was reused.
      expect(after.cacheRebuilt).toBe(true);
      expect(after.index).toEqual(before.index);
      expect(after.index.docs).toHaveLength(2);
    },
  );
});
