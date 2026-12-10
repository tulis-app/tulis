import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { CacheError } from "./cache-error.js";
import { createCacheKey } from "./cache-key.js";
import { openCache, type OpenCache } from "./open-cache.js";
import { pruneCache } from "./prune.js";
import { createTempFolders } from "../test-support/temp-folders.js";
import { problemOf } from "../test-support/problem-of.js";

const isWindows = process.platform === "win32";
const key = createCacheKey([]);
const KEEP = "11".repeat(20);
const OLD = "22".repeat(20);
const BLOB = "ab".repeat(20);
const temp = createTempFolders("tulis-ps-");

afterEach(() => {
  temp.removeAll();
});

async function newCache(): Promise<{ cache: OpenCache; dir: string }> {
  const dir = temp.make();
  return { cache: await openCache({ gitCommonDir: dir }, key), dir };
}

function cachePath(dir: string, ...below: string[]): string {
  return join(dir, "tulis", "cache", ...below);
}

/** An outside folder holding bait files named like cache files. */
function makeOutside(): string {
  const outside = temp.make();
  writeFileSync(join(outside, `${OLD}.json`), "BAIT");
  mkdirSync(join(outside, "ab"));
  writeFileSync(join(outside, "ab", `${BLOB}.json`), "BAIT");
  return outside;
}

function expectUntouched(outside: string): void {
  expect(readdirSync(outside).sort()).toEqual([`${OLD}.json`, "ab"]);
  expect(readFileSync(join(outside, `${OLD}.json`), "utf8")).toBe("BAIT");
  expect(readFileSync(join(outside, "ab", `${BLOB}.json`), "utf8")).toBe(
    "BAIT",
  );
}

describe("pruneCache never follows a link", () => {
  it("refuses blobs as a link to an outside folder", async () => {
    const { cache, dir } = await newCache();
    const outside = makeOutside();
    symlinkSync(outside, cachePath(dir, "blobs"), "junction");
    // Control: a plain listing through the link shows the outside names.
    expect(readdirSync(cachePath(dir, "blobs")).sort()).toEqual([
      `${OLD}.json`,
      "ab",
    ]);
    expect(await problemOf(() => pruneCache(cache, [KEEP]), CacheError)).toBe(
      "not-a-real-folder",
    );
    expectUntouched(outside);
  });

  it("refuses a fan-out folder as a link to an outside folder", async () => {
    const { cache, dir } = await newCache();
    const outside = makeOutside();
    mkdirSync(cachePath(dir, "blobs"));
    symlinkSync(join(outside, "ab"), cachePath(dir, "blobs", "ab"), "junction");
    // Control: a plain listing through the link shows the outside entry.
    expect(readdirSync(cachePath(dir, "blobs", "ab"))).toEqual([
      `${BLOB}.json`,
    ]);
    expect(await problemOf(() => pruneCache(cache, [KEEP]), CacheError)).toBe(
      "not-a-real-folder",
    );
    expectUntouched(outside);
  });

  it("refuses manifests as a link to an outside folder", async () => {
    const { cache, dir } = await newCache();
    const outside = makeOutside();
    symlinkSync(outside, cachePath(dir, "manifests"), "junction");
    expect(readdirSync(cachePath(dir, "manifests")).sort()).toContain(
      `${OLD}.json`,
    );
    expect(await problemOf(() => pruneCache(cache, [KEEP]), CacheError)).toBe(
      "not-a-real-folder",
    );
    expectUntouched(outside);
  });

  it("refuses indexes as a link to an outside folder", async () => {
    const { cache, dir } = await newCache();
    const outside = makeOutside();
    symlinkSync(outside, cachePath(dir, "indexes"), "junction");
    expect(await problemOf(() => pruneCache(cache, [KEEP]), CacheError)).toBe(
      "not-a-real-folder",
    );
    expectUntouched(outside);
  });

  it.skipIf(isWindows)(
    "refuses an old manifest file that is a link to an outside file",
    async () => {
      const { cache, dir } = await newCache();
      const outside = makeOutside();
      mkdirSync(cachePath(dir, "manifests"));
      const link = cachePath(dir, "manifests", `${OLD}.json`);
      symlinkSync(join(outside, `${OLD}.json`), link);
      // Control: a plain read through the link reaches the outside file.
      expect(readFileSync(link, "utf8")).toBe("BAIT");
      expect(await problemOf(() => pruneCache(cache, [KEEP]), CacheError)).toBe(
        "not-a-real-folder",
      );
      expectUntouched(outside);
      expect(existsSync(link)).toBe(true);
    },
  );

  it.skipIf(isWindows)(
    "refuses a blob entry file that is a link to an outside file",
    async () => {
      const { cache, dir } = await newCache();
      const outside = makeOutside();
      mkdirSync(cachePath(dir, "blobs", "ab"), { recursive: true });
      const link = cachePath(dir, "blobs", "ab", `${BLOB}.json`);
      symlinkSync(join(outside, "ab", `${BLOB}.json`), link);
      expect(await problemOf(() => pruneCache(cache, [KEEP]), CacheError)).toBe(
        "not-a-real-folder",
      );
      expectUntouched(outside);
    },
  );

  it("refuses a folder named like a manifest file", async () => {
    const { cache, dir } = await newCache();
    mkdirSync(cachePath(dir, "manifests", `${OLD}.json`), { recursive: true });
    writeFileSync(cachePath(dir, "manifests", `${OLD}.json`, "f"), "x");
    expect(await problemOf(() => pruneCache(cache, [KEEP]), CacheError)).toBe(
      "not-a-real-folder",
    );
    expect(existsSync(cachePath(dir, "manifests", `${OLD}.json`, "f"))).toBe(
      true,
    );
  });

  it.each([
    ["blobs", ["blobs"]],
    ["a fan-out folder", ["blobs", "ab"]],
    ["manifests", ["manifests"]],
    ["indexes", ["indexes"]],
  ])(
    "refuses %s as a link to an empty folder (nothing to delete)",
    async (_n, below) => {
      const { cache, dir } = await newCache();
      const empty = temp.make();
      mkdirSync(join(cachePath(dir, ...below), ".."), { recursive: true });
      symlinkSync(empty, cachePath(dir, ...below), "junction");
      expect(await problemOf(() => pruneCache(cache, [KEEP]), CacheError)).toBe(
        "not-a-real-folder",
      );
      expect(readdirSync(empty)).toEqual([]);
    },
  );
});
