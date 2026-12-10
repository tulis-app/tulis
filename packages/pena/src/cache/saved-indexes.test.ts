import {
  existsSync,
  mkdirSync,
  readdirSync,
  truncateSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { CacheError } from "./cache-error.js";
import { createCacheKey } from "./cache-key.js";
import { openCache, type OpenCache } from "./open-cache.js";
import {
  MAX_SAVED_INDEX_BYTES,
  readSavedIndex,
  writeSavedIndex,
} from "./saved-indexes.js";
import { problemOf } from "../test-support/problem-of.js";
import { createTempFolders } from "../test-support/temp-folders.js";

const temp = createTempFolders("tulis-si-");
const C1 = "ab".repeat(20);
const C2 = "cd".repeat(20);
const C256 = "ef".repeat(32);
const key = createCacheKey([]);

afterEach(() => {
  temp.removeAll();
});

async function newCache(): Promise<{ cache: OpenCache; dir: string }> {
  const dir = temp.make();
  return { cache: await openCache({ gitCommonDir: dir }, key), dir };
}

function indexFile(dir: string, commit: string): string {
  return join(dir, "tulis", "cache", "indexes", `${commit}.json`);
}

function plant(
  dir: string,
  commit: string,
  content: string | Uint8Array,
): void {
  mkdirSync(join(dir, "tulis", "cache", "indexes"), { recursive: true });
  writeFileSync(indexFile(dir, commit), content);
}

const anything = (data: unknown): unknown => data;

describe("saved indexes", () => {
  it.each([
    ["SHA-1", C1],
    ["SHA-256", C256],
  ])("round trips data with a %s commit", async (_n, commit) => {
    const { cache } = await newCache();
    const data = { a: [1, "two", null], b: { c: true } };
    await writeSavedIndex(cache, commit, data);
    expect(await readSavedIndex(cache, commit, anything)).toEqual({
      kind: "found",
      value: data,
    });
  });

  it("stores falsy data such as null", async () => {
    const { cache } = await newCache();
    await writeSavedIndex(cache, C1, null);
    const read = await readSavedIndex(cache, C1, (d) => ({ d }));
    expect(read).toEqual({ kind: "found", value: { d: null } });
  });

  it("reads an unwritten commit as missing", async () => {
    const { cache } = await newCache();
    expect(await readSavedIndex(cache, C1, anything)).toEqual({
      kind: "missing",
    });
  });

  it("writes indexes/<commit>.json with no temp files", async () => {
    const { cache, dir } = await newCache();
    await writeSavedIndex(cache, C1, [1]);
    expect(existsSync(indexFile(dir, C1))).toBe(true);
    expect(readdirSync(join(dir, "tulis", "cache", "indexes"))).toEqual([
      `${C1}.json`,
    ]);
  });

  it("replaces an earlier file", async () => {
    const { cache } = await newCache();
    await writeSavedIndex(cache, C1, { v: 1 });
    await writeSavedIndex(cache, C1, { v: 2 });
    expect(await readSavedIndex(cache, C1, anything)).toEqual({
      kind: "found",
      value: { v: 2 },
    });
  });

  it("keeps commits apart", async () => {
    const { cache } = await newCache();
    await writeSavedIndex(cache, C1, "one");
    await writeSavedIndex(cache, C2, "two");
    expect(await readSavedIndex(cache, C1, anything)).toEqual({
      kind: "found",
      value: "one",
    });
  });

  const damaged: readonly (readonly [string, string | Uint8Array])[] = [
    ["wrong commit inside", `{"commit":"${C2}","data":1}`],
    ["no commit", `{"data":1}`],
    ["no data", `{"commit":"${C1}"}`],
    ["an array", "[]"],
    ["null", "null"],
    ["not JSON", "{nope"],
    ["not UTF-8", Uint8Array.from([0x7b, 0xff, 0xfe, 0x7d])],
  ];

  it.each(damaged)("reads %s as bad", async (_n, content) => {
    const { cache, dir } = await newCache();
    plant(dir, C1, content);
    expect((await readSavedIndex(cache, C1, anything)).kind).toBe("bad");
  });

  it("reads a file over the limit as bad", async () => {
    const { cache, dir } = await newCache();
    plant(dir, C1, "");
    truncateSync(indexFile(dir, C1), MAX_SAVED_INDEX_BYTES + 1);
    expect((await readSavedIndex(cache, C1, anything)).kind).toBe("bad");
  });

  it("reads a file at exactly the limit without a size error", async () => {
    const { cache, dir } = await newCache();
    plant(dir, C1, "");
    truncateSync(indexFile(dir, C1), MAX_SAVED_INDEX_BYTES);
    const read = await readSavedIndex(cache, C1, anything);
    expect(read).toMatchObject({
      kind: "bad",
      reason: "The cache file is not valid JSON.",
    });
  });

  it("refuses to write data over the limit and writes nothing", async () => {
    const { cache, dir } = await newCache();
    const big = "x".repeat(MAX_SAVED_INDEX_BYTES);
    expect(
      await problemOf(() => writeSavedIndex(cache, C1, big), CacheError),
    ).toBe("too-large");
    expect(existsSync(join(dir, "tulis", "cache", "indexes"))).toBe(false);
  });

  it("reads as bad when parse returns undefined", async () => {
    const { cache } = await newCache();
    await writeSavedIndex(cache, C1, { v: 1 });
    expect(await readSavedIndex(cache, C1, () => undefined)).toMatchObject({
      kind: "bad",
    });
  });

  it("refuses data JSON cannot hold", async () => {
    const { cache } = await newCache();
    const loop: Record<string, unknown> = {};
    loop.self = loop;
    expect(
      await problemOf(() => writeSavedIndex(cache, C1, loop), CacheError),
    ).toBe("unreadable");
    expect(
      await problemOf(
        () => writeSavedIndex(cache, C1, () => undefined),
        CacheError,
      ),
    ).toBe("unreadable");
  });
});
