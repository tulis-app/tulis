import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { CacheError } from "./cache-error.js";
import { createCacheKey } from "./cache-key.js";
import { readCacheState, writeCacheState } from "./cache-state.js";
import { openCache, type OpenCache } from "./open-cache.js";
import { readSavedIndex, writeSavedIndex } from "./saved-indexes.js";
import { createTempFolders } from "../test-support/temp-folders.js";
import { problemOf } from "../test-support/problem-of.js";

const isWindows = process.platform === "win32";
const key = createCacheKey([]);
const COMMIT = "12".repeat(20);
const temp = createTempFolders("tulis-cx-");

afterEach(() => {
  temp.removeAll();
});

async function newCache(): Promise<{ cache: OpenCache; dir: string }> {
  const dir = temp.make();
  return { cache: await openCache({ gitCommonDir: dir }, key), dir };
}

function makeOutside(): string {
  const outside = temp.make();
  writeFileSync(join(outside, "keep.txt"), "KEEP");
  return outside;
}

const anything = (data: unknown): unknown => data;

describe("saved indexes: bad commit IDs", () => {
  it.each(["../../x", "ab/../cd", "AB".repeat(20), "", "--output=x"])(
    "are refused before any file system call: %j",
    async (id) => {
      const { cache, dir } = await newCache();
      const before = readdirSync(join(dir, "tulis", "cache")).sort();
      expect(
        await problemOf(() => writeSavedIndex(cache, id, 1), CacheError),
      ).toBe("bad-id");
      expect(
        await problemOf(() => readSavedIndex(cache, id, anything), CacheError),
      ).toBe("bad-id");
      expect(readdirSync(join(dir, "tulis", "cache")).sort()).toEqual(before);
    },
  );
});

describe("saved indexes: links", () => {
  it("refuses indexes/ as a link to an outside folder", async () => {
    const { cache, dir } = await newCache();
    const outside = makeOutside();
    symlinkSync(outside, join(dir, "tulis", "cache", "indexes"), "junction");
    // Control: a plain write through the link lands outside.
    writeFileSync(join(dir, "tulis", "cache", "indexes", "planted"), "x");
    expect(existsSync(join(outside, "planted"))).toBe(true);
    rmSync(join(outside, "planted"));

    expect(
      await problemOf(() => writeSavedIndex(cache, COMMIT, 1), CacheError),
    ).toBe("not-a-real-folder");
    expect(
      await problemOf(
        () => readSavedIndex(cache, COMMIT, anything),
        CacheError,
      ),
    ).toBe("not-a-real-folder");
    expect(readdirSync(outside)).toEqual(["keep.txt"]);
  });

  it.skipIf(isWindows)(
    "refuses the index file as a link, and writes nothing through it",
    async () => {
      const { cache, dir } = await newCache();
      const outside = makeOutside();
      mkdirSync(join(dir, "tulis", "cache", "indexes"));
      const link = join(dir, "tulis", "cache", "indexes", `${COMMIT}.json`);
      symlinkSync(join(outside, "keep.txt"), link);
      // Control: a plain write through the link changes the outside file.
      writeFileSync(link, "CHANGED");
      expect(readFileSync(join(outside, "keep.txt"), "utf8")).toBe("CHANGED");
      writeFileSync(join(outside, "keep.txt"), "KEEP");

      expect(
        await problemOf(() => writeSavedIndex(cache, COMMIT, 1), CacheError),
      ).toBe("not-a-real-folder");
      expect(
        await problemOf(
          () => readSavedIndex(cache, COMMIT, anything),
          CacheError,
        ),
      ).toBe("not-a-real-folder");
      expect(readFileSync(join(outside, "keep.txt"), "utf8")).toBe("KEEP");
      expect(readdirSync(outside)).toEqual(["keep.txt"]);
    },
  );
});

describe("state file: links", () => {
  it.skipIf(isWindows)(
    "refuses state.json as a link on read and on write",
    async () => {
      const { cache, dir } = await newCache();
      const outside = makeOutside();
      const link = join(dir, "tulis", "cache", "state.json");
      symlinkSync(join(outside, "keep.txt"), link);
      // Control: a plain write through the link changes the outside file.
      writeFileSync(link, "CHANGED");
      expect(readFileSync(join(outside, "keep.txt"), "utf8")).toBe("CHANGED");
      writeFileSync(join(outside, "keep.txt"), "KEEP");

      expect(await problemOf(() => readCacheState(cache), CacheError)).toBe(
        "not-a-real-folder",
      );
      expect(
        await problemOf(
          () => writeCacheState(cache, { recent: [], prunedAt: 1 }),
          CacheError,
        ),
      ).toBe("not-a-real-folder");
      expect(readFileSync(join(outside, "keep.txt"), "utf8")).toBe("KEEP");
      expect(readdirSync(outside)).toEqual(["keep.txt"]);
    },
  );

  it("refuses state.json as a link to a folder on read and write", async () => {
    const { cache, dir } = await newCache();
    const outside = makeOutside();
    symlinkSync(outside, join(dir, "tulis", "cache", "state.json"), "junction");
    expect(await problemOf(() => readCacheState(cache), CacheError)).toBe(
      "not-a-real-folder",
    );
    expect(
      await problemOf(
        () => writeCacheState(cache, { recent: [], prunedAt: 1 }),
        CacheError,
      ),
    ).toBe("not-a-real-folder");
    expect(readdirSync(outside)).toEqual(["keep.txt"]);
  });

  it("reads a folder at state.json as empty, not as a throw", async () => {
    const { cache, dir } = await newCache();
    mkdirSync(join(dir, "tulis", "cache", "state.json"));
    expect(await readCacheState(cache)).toEqual({
      recent: [],
      prunedAt: undefined,
    });
  });
});
