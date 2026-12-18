import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { writeBlobEntry } from "./blob-entries.js";
import { CacheError } from "./cache-error.js";
import { createCacheKey } from "./cache-key.js";
import { writeCacheState } from "./cache-state.js";
import { writeHistoryState } from "./history-state.js";
import { writeManifest } from "./manifests.js";
import { openCache, type OpenCache } from "./open-cache.js";
import { isPruneDue, PRUNE_INTERVAL_MS, pruneCache } from "./prune.js";
import { writeSavedIndex } from "./saved-indexes.js";

// A name that listFolder reports but that is already gone when removeFile runs:
// the window in which another Tulis process removes the same file.
const ghost = vi.hoisted(() => ({ name: undefined as string | undefined }));

vi.mock("../paths/safe-file.js", async (importOriginal) => {
  const original =
    await importOriginal<typeof import("../paths/safe-file.js")>();
  return {
    ...original,
    listFolder: async (root: string, path: readonly string[]) => {
      const names = await original.listFolder(root, path);
      const last = path[path.length - 1];
      if (ghost.name === undefined || last !== "manifests") {
        return names;
      }
      return [...(names ?? []), ghost.name];
    },
  };
});

const folders: string[] = [];
const key = createCacheKey([]);

/** A 40-character ID from a two-character piece, e.g. "ab" gives "abab...". */
function id(piece: string): string {
  return piece.repeat(20);
}

afterEach(() => {
  for (const folder of folders.splice(0)) {
    rmSync(folder, { recursive: true, force: true });
  }
});

async function newCache(): Promise<{ cache: OpenCache; dir: string }> {
  const dir = realpathSync.native(mkdtempSync(join(tmpdir(), "tulis-pr-")));
  folders.push(dir);
  return { cache: await openCache({ gitCommonDir: dir }, key), dir };
}

function cachePath(dir: string, ...below: string[]): string {
  return join(dir, "tulis", "cache", ...below);
}

function names(dir: string, ...below: string[]): string[] {
  return readdirSync(cachePath(dir, ...below)).sort();
}

async function manifest(
  cache: OpenCache,
  commit: string,
  blobs: readonly string[],
): Promise<void> {
  const files = new Map(blobs.map((blob, n) => [`d${String(n)}.md`, blob]));
  await writeManifest(cache, { commit, files });
}

async function throws(run: () => Promise<unknown>): Promise<unknown> {
  try {
    await run();
  } catch (error) {
    return error;
  }
  return undefined;
}

describe("isPruneDue", () => {
  const now = 1_700_000_000_000;

  it("is due when never pruned", () => {
    expect(isPruneDue(undefined, now)).toBe(true);
  });

  it("is not due 1 ms short of a day", () => {
    expect(isPruneDue(now - PRUNE_INTERVAL_MS + 1, now)).toBe(false);
  });

  it("is due after exactly a day, and after more", () => {
    expect(isPruneDue(now - PRUNE_INTERVAL_MS, now)).toBe(true);
    expect(isPruneDue(now - PRUNE_INTERVAL_MS - 1, now)).toBe(true);
    expect(isPruneDue(0, now)).toBe(true);
  });

  it("is not due just after a run", () => {
    expect(isPruneDue(now, now)).toBe(false);
  });

  it("is due when prunedAt is in the future", () => {
    expect(isPruneDue(now + 1, now)).toBe(true);
    expect(isPruneDue(now + 10 * PRUNE_INTERVAL_MS, now)).toBe(true);
  });
});

describe("pruneCache", () => {
  const c1 = id("11");
  const c2 = id("22");
  const c3 = id("33");
  const c4 = id("44");
  const c5 = id("55");
  const shared = id("a1");
  const old1 = id("b2");
  const old2 = id("b3");
  const only4 = id("c4");
  const only5 = id("c5");
  const orphan = id("d6");
  const wrongFanOut = id("cd");

  function blobFile(blob: string): string[] {
    return ["blobs", blob.slice(0, 2), `${blob}.json`];
  }

  async function fill(): Promise<{ cache: OpenCache; dir: string }> {
    const made = await newCache();
    const { cache, dir } = made;
    await manifest(cache, c1, [old1, old2]);
    await manifest(cache, c2, [old2, shared]);
    await manifest(cache, c3, [shared]);
    await manifest(cache, c4, [shared, only4]);
    await manifest(cache, c5, [only5]);
    for (const commit of [c1, c2, c3, c4]) {
      await writeSavedIndex(cache, commit, { commit });
    }
    for (const blob of [shared, old1, old2, only4, only5, orphan]) {
      await writeBlobEntry(cache, blob, { blob });
    }
    await writeCacheState(cache, { recent: [c5, c4, c3], prunedAt: 5 });
    // Things pruning must leave alone.
    writeFileSync(cachePath(dir, "README"), "x");
    writeFileSync(cachePath(dir, "manifests", `${c1}.json.tmp-123`), "x");
    writeFileSync(cachePath(dir, "manifests", "README"), "x");
    // Ends in .json but is not an object ID, so no reader would look for it.
    writeFileSync(cachePath(dir, "manifests", "notes.json"), "x");
    writeFileSync(cachePath(dir, "indexes", "notes.json"), "x");
    writeFileSync(cachePath(dir, "indexes", ".tulis-write-ab.tmp"), "x");
    writeFileSync(
      cachePath(dir, ...blobFile(shared)).replace(".json", ".tmp"),
      "x",
    );
    mkdirSync(cachePath(dir, "blobs", "ab"), { recursive: true });
    writeFileSync(cachePath(dir, "blobs", "ab", `${wrongFanOut}.json`), "x");
    mkdirSync(cachePath(dir, "blobs", "zz"));
    writeFileSync(cachePath(dir, "blobs", "zz", `${old1}.json`), "x");
    mkdirSync(cachePath(dir, "other"));
    writeFileSync(cachePath(dir, "other", `${c1}.json`), "x");
    return made;
  }

  it("deletes exactly the old manifests, indexes and unreferenced blobs", async () => {
    const { cache, dir } = await fill();
    const result = await pruneCache(cache, [c5, c4, c3]);
    expect(result).toEqual({ manifests: 2, savedIndexes: 2, blobs: 3 });

    expect(names(dir, "manifests")).toEqual(
      [
        `${c1}.json.tmp-123`,
        "README",
        "notes.json",
        `${c3}.json`,
        `${c4}.json`,
        `${c5}.json`,
      ].sort(),
    );
    expect(names(dir, "indexes")).toEqual(
      [".tulis-write-ab.tmp", "notes.json", `${c3}.json`, `${c4}.json`].sort(),
    );
    for (const gone of [old1, old2, orphan]) {
      expect(existsSync(cachePath(dir, ...blobFile(gone)))).toBe(false);
    }
    for (const stays of [shared, only4, only5]) {
      expect(existsSync(cachePath(dir, ...blobFile(stays)))).toBe(true);
    }
    expect(names(dir)).toEqual([
      "README",
      "blobs",
      "indexes",
      "key.json",
      "manifests",
      "other",
      "state.json",
    ]);
    expect(names(dir, "blobs", "ab")).toEqual([`${wrongFanOut}.json`]);
    expect(names(dir, "blobs", "zz")).toEqual([`${old1}.json`]);
    expect(names(dir, "other")).toEqual([`${c1}.json`]);
  });

  it("a second run deletes nothing more", async () => {
    const { cache } = await fill();
    await pruneCache(cache, [c5, c4, c3]);
    expect(await pruneCache(cache, [c5, c4, c3])).toEqual({
      manifests: 0,
      savedIndexes: 0,
      blobs: 0,
    });
  });

  it("keeps one commit when only one is given", async () => {
    const { cache, dir } = await fill();
    const result = await pruneCache(cache, [c5]);
    expect(result).toEqual({ manifests: 4, savedIndexes: 4, blobs: 5 });
    expect(existsSync(cachePath(dir, ...blobFile(only5)))).toBe(true);
    expect(existsSync(cachePath(dir, ...blobFile(shared)))).toBe(false);
  });

  it("returns zeros on a fresh cache", async () => {
    const { cache, dir } = await newCache();
    expect(await pruneCache(cache, [c1])).toEqual({
      manifests: 0,
      savedIndexes: 0,
      blobs: 0,
    });
    expect(names(dir)).toEqual(["key.json"]);
  });

  it("a damaged kept manifest protects nothing, and its file stays", async () => {
    const { cache, dir } = await newCache();
    await manifest(cache, c1, [old1]);
    await manifest(cache, c2, [shared]);
    await writeBlobEntry(cache, old1, 1);
    await writeBlobEntry(cache, shared, 1);
    writeFileSync(cachePath(dir, "manifests", `${c2}.json`), "{nope");
    const result = await pruneCache(cache, [c2]);
    expect(result).toEqual({ manifests: 1, savedIndexes: 0, blobs: 2 });
    expect(names(dir, "manifests")).toEqual([`${c2}.json`]);
  });

  it("a missing kept manifest protects nothing and keeps the saved index", async () => {
    const { cache, dir } = await newCache();
    await writeSavedIndex(cache, c2, 1);
    await writeBlobEntry(cache, shared, 1);
    const result = await pruneCache(cache, [c2]);
    expect(result).toEqual({ manifests: 0, savedIndexes: 0, blobs: 1 });
    expect(names(dir, "indexes")).toEqual([`${c2}.json`]);
  });

  it.each([
    ["empty", []],
    ["4 commits", [c1, c2, c3, c4]],
    ["a duplicate", [c1, c1]],
    ["a bad ID", [c1, "nope"]],
    ["a flag-like ID", ["--x"]],
  ])("throws for keep %s and deletes nothing", async (_n, keep) => {
    const { cache, dir } = await fill();
    const before = names(dir, "manifests");
    const error = await throws(() => pruneCache(cache, keep));
    expect(error).toBeInstanceOf(Error);
    expect(names(dir, "manifests")).toEqual(before);
    expect(existsSync(cachePath(dir, ...blobFile(orphan)))).toBe(true);
    expect(existsSync(cachePath(dir, "indexes", `${c1}.json`))).toBe(true);
  });

  it("does not count a file that another process removed first", async () => {
    const { cache, dir } = await newCache();
    await manifest(cache, c1, [old1]);
    await manifest(cache, c2, [shared]);
    rmSync(cachePath(dir, "manifests", `${c1}.json`));
    expect(await pruneCache(cache, [c2])).toEqual({
      manifests: 0,
      savedIndexes: 0,
      blobs: 0,
    });
  });

  it("is not an error, and not counted, when a listed file is gone before removal", async () => {
    const { cache, dir } = await newCache();
    await manifest(cache, c1, [old1]);
    await manifest(cache, c2, [shared]);
    ghost.name = `${c3}.json`;
    try {
      expect(await pruneCache(cache, [c2])).toEqual({
        manifests: 1,
        savedIndexes: 0,
        blobs: 0,
      });
    } finally {
      ghost.name = undefined;
    }
    expect(names(dir, "manifests")).toEqual([`${c2}.json`]);
  });

  // Guard: catches a hang or runaway loop, not a slowdown; disk work on Windows
  // CI runs 10 to 30 times slower. The whole test takes about 2 s on a Mac, but
  // the prune alone took 27 s on Windows CI once, so the limit leaves room.
  it(
    "prunes 10,000 blob entries well within the time limit",
    { timeout: 120_000 },
    async () => {
      const { cache, dir } = await newCache();
      await manifest(cache, c1, [shared]);
      const total = 10_000;
      for (let n = 0; n < total; n += 1) {
        const blob = `${n.toString(16).padStart(4, "0")}${"0".repeat(36)}`;
        const folder = cachePath(dir, "blobs", blob.slice(0, 2));
        mkdirSync(folder, { recursive: true });
        writeFileSync(join(folder, `${blob}.json`), "x");
      }
      const started = Date.now();
      const result = await pruneCache(cache, [c1]);
      expect(result.blobs).toBe(total);
      expect(Date.now() - started).toBeLessThan(60_000);
    },
  );

  it("throws CacheError, not a raw error, for a file where a folder belongs", async () => {
    const { cache, dir } = await newCache();
    writeFileSync(cachePath(dir, "blobs"), "x");
    const error = await throws(() => pruneCache(cache, [c1]));
    expect(error).toBeInstanceOf(CacheError);
  });
});

describe("pruneCache and the history resume point", () => {
  it("keeps history.json", async () => {
    const { cache, dir } = await newCache();
    const state = {
      lastCommit: id("aa"),
      docSettingsHash: "ab".repeat(32),
      swaps: {
        groups: [],
        candidates: [],
        pairsOverLimit: 0,
        inCode: 0,
        inMarkup: 0,
      },
    };
    await writeHistoryState(cache, state);
    await manifest(cache, id("bb"), []);
    await pruneCache(cache, [id("cc")]);
    // Control: the unkept manifest is gone, so the prune did run.
    expect(existsSync(cachePath(dir, "manifests", `${id("bb")}.json`))).toBe(
      false,
    );
    expect(existsSync(cachePath(dir, "history.json"))).toBe(true);
    expect(readFileSync(cachePath(dir, "history.json"), "utf8")).toBe(
      JSON.stringify(state),
    );
  });
});
