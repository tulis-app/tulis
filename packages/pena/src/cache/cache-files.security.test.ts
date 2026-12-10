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
import { readBlobEntry, writeBlobEntry } from "./blob-entries.js";
import { CacheError } from "./cache-error.js";
import { createCacheKey } from "./cache-key.js";
import { readManifest, writeManifest } from "./manifests.js";
import { openCache, type OpenCache } from "./open-cache.js";
import { createTempFolders } from "../test-support/temp-folders.js";
import { problemOf } from "../test-support/problem-of.js";

const isWindows = process.platform === "win32";
const key = createCacheKey([]);
const ID = "ab".repeat(20);
const COMMIT = "12".repeat(20);
const temp = createTempFolders("tulis-cf-");

afterEach(() => {
  temp.removeAll();
});

async function newCache(): Promise<{ cache: OpenCache; dir: string }> {
  const dir = temp.make();
  return { cache: await openCache({ gitCommonDir: dir }, key), dir };
}

const anything = (data: unknown): unknown => data;
const manifest = { commit: COMMIT, files: new Map([["a.md", ID]]) };

describe("bad IDs", () => {
  const ids = [
    "../../x",
    "ab/../../cd",
    "ab".repeat(20).slice(1),
    "AB".repeat(20),
    "",
    "--output=x",
  ];

  it.each(ids)("are refused before any file system call: %j", async (id) => {
    const { cache, dir } = await newCache();
    const before = readdirSync(join(dir, "tulis", "cache")).sort();
    expect(
      await problemOf(() => writeBlobEntry(cache, id, 1), CacheError),
    ).toBe("bad-id");
    expect(
      await problemOf(() => readBlobEntry(cache, id, anything), CacheError),
    ).toBe("bad-id");
    expect(
      await problemOf(
        () => writeManifest(cache, { ...manifest, commit: id }),
        CacheError,
      ),
    ).toBe("bad-id");
    expect(await problemOf(() => readManifest(cache, id), CacheError)).toBe(
      "bad-id",
    );
    expect(readdirSync(join(dir, "tulis", "cache")).sort()).toEqual(before);
  });

  it("control: a good ID creates folders", async () => {
    const { cache, dir } = await newCache();
    await writeBlobEntry(cache, ID, 1);
    expect(existsSync(join(dir, "tulis", "cache", "blobs", "ab"))).toBe(true);
  });
});

describe("folder links under the cache", () => {
  function link(dir: string, outside: string, ...below: string[]): void {
    const path = join(dir, "tulis", "cache", ...below);
    mkdirSync(join(path, ".."), { recursive: true });
    symlinkSync(outside, path, "junction");
  }

  async function expectRefused(
    cache: OpenCache,
    outside: string,
  ): Promise<void> {
    expect(
      await problemOf(() => writeBlobEntry(cache, ID, { v: 1 }), CacheError),
    ).toBe("not-a-real-folder");
    expect(
      await problemOf(() => readBlobEntry(cache, ID, anything), CacheError),
    ).toBe("not-a-real-folder");
    expect(readdirSync(outside)).toEqual(["keep.txt"]);
    expect(readFileSync(join(outside, "keep.txt"), "utf8")).toBe("KEEP");
  }

  function makeOutside(): string {
    const outside = temp.make();
    writeFileSync(join(outside, "keep.txt"), "KEEP");
    return outside;
  }

  it("refuses blobs as a link to an outside folder", async () => {
    const { cache, dir } = await newCache();
    const outside = makeOutside();
    link(dir, outside, "blobs");
    // Control: a plain write through the link lands outside.
    writeFileSync(join(dir, "tulis", "cache", "blobs", "planted"), "x");
    expect(existsSync(join(outside, "planted"))).toBe(true);
    rmSync(join(outside, "planted"));
    await expectRefused(cache, outside);
  });

  it("refuses blobs/<2 hex> as a link to an outside folder", async () => {
    const { cache, dir } = await newCache();
    const outside = makeOutside();
    link(dir, outside, "blobs", "ab");
    writeFileSync(join(dir, "tulis", "cache", "blobs", "ab", "planted"), "x");
    expect(existsSync(join(outside, "planted"))).toBe(true);
    rmSync(join(outside, "planted"));
    await expectRefused(cache, outside);
  });

  it("refuses manifests as a link to an outside folder", async () => {
    const { cache, dir } = await newCache();
    const outside = makeOutside();
    link(dir, outside, "manifests");
    writeFileSync(join(dir, "tulis", "cache", "manifests", "planted"), "x");
    expect(existsSync(join(outside, "planted"))).toBe(true);
    rmSync(join(outside, "planted"));
    expect(
      await problemOf(() => writeManifest(cache, manifest), CacheError),
    ).toBe("not-a-real-folder");
    expect(await problemOf(() => readManifest(cache, COMMIT), CacheError)).toBe(
      "not-a-real-folder",
    );
    expect(readdirSync(outside)).toEqual(["keep.txt"]);
  });
});

describe("file links", () => {
  it.skipIf(isWindows)(
    "refuses an entry that is a link to an outside file",
    async () => {
      const { cache, dir } = await newCache();
      const outside = temp.make();
      const secret = join(outside, "secret.json");
      writeFileSync(secret, "ORIGINAL");
      mkdirSync(join(dir, "tulis", "cache", "blobs", "ab"), {
        recursive: true,
      });
      const file = join(dir, "tulis", "cache", "blobs", "ab", `${ID}.json`);
      symlinkSync(secret, file);

      // Control: a plain write follows the link.
      writeFileSync(file, "CHANGED");
      expect(readFileSync(secret, "utf8")).toBe("CHANGED");
      writeFileSync(secret, "ORIGINAL");

      expect(
        await problemOf(() => readBlobEntry(cache, ID, anything), CacheError),
      ).toBe("not-a-real-folder");
      expect(
        await problemOf(() => writeBlobEntry(cache, ID, { v: 1 }), CacheError),
      ).toBe("not-a-real-folder");
      expect(readFileSync(secret, "utf8")).toBe("ORIGINAL");
    },
  );

  it.skipIf(isWindows)(
    "refuses a manifest that is a link to an outside file",
    async () => {
      const { cache, dir } = await newCache();
      const outside = temp.make();
      const secret = join(outside, "secret.json");
      writeFileSync(secret, "ORIGINAL");
      mkdirSync(join(dir, "tulis", "cache", "manifests"), { recursive: true });
      symlinkSync(
        secret,
        join(dir, "tulis", "cache", "manifests", `${COMMIT}.json`),
      );
      expect(
        await problemOf(() => readManifest(cache, COMMIT), CacheError),
      ).toBe("not-a-real-folder");
      expect(
        await problemOf(() => writeManifest(cache, manifest), CacheError),
      ).toBe("not-a-real-folder");
      expect(readFileSync(secret, "utf8")).toBe("ORIGINAL");
    },
  );
});
