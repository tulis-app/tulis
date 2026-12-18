import {
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { problemOf } from "../test-support/problem-of.js";
import { createTempFolders } from "../test-support/temp-folders.js";
import { CacheError } from "./cache-error.js";
import { createCacheKey } from "./cache-key.js";
import { openCache } from "./open-cache.js";
import {
  PENDING_PATH,
  readPendingGroups,
  readSavedPendingGroups,
  writePendingGroups,
} from "./pending-state.js";

const isWindows = process.platform === "win32";
const temp = createTempFolders("tulis-pends-saved-");

const GROUP =
  '{"id":"click-select","words":["click","select"],"templates":{"templatePairs":2,"docs":2,"examples":[]},"history":null}';
const GOOD = `{"groups":[${GROUP}],"overLimit":3}`;

afterEach(() => {
  temp.removeAll();
});

function pendingFile(dir: string): string {
  return join(dir, ...PENDING_PATH);
}

/** A cache made with one key, holding a saved list. */
async function savedCache(): Promise<string> {
  const dir = temp.make();
  await openCache({ gitCommonDir: dir }, createCacheKey([]));
  writeFileSync(pendingFile(dir), GOOD);
  return dir;
}

describe("readSavedPendingGroups", () => {
  const OTHER_KEY = createCacheKey([
    { id: "x", kind: "synonym", variants: ["a", "b"], source: "team" },
  ]);

  it("reads the list when the cache key differs, and deletes nothing", async () => {
    const dir = await savedCache();
    const result = await readSavedPendingGroups({ gitCommonDir: dir });
    expect(result?.groups.map((g) => g.id)).toEqual(["click-select"]);
    expect(result?.overLimit).toBe(3);
    expect(readFileSync(pendingFile(dir), "utf8")).toBe(GOOD);
    expect(existsSync(join(dir, "tulis", "cache", "key.json"))).toBe(true);
  });

  it("keeps the saved list when the cache is rebuilt for a new key", async () => {
    const dir = await savedCache();
    const rebuilt = await openCache({ gitCommonDir: dir }, OTHER_KEY);
    expect(rebuilt.rebuilt).toBe(true);
    expect(existsSync(pendingFile(dir))).toBe(true);
    expect(
      (await readSavedPendingGroups({ gitCommonDir: dir }))?.groups,
    ).toHaveLength(1);
    expect((await readPendingGroups(rebuilt))?.groups).toHaveLength(1);
    // A list written after the rebuild is read too.
    await writePendingGroups(rebuilt, { groups: [], overLimit: 1 });
    expect(await readSavedPendingGroups({ gitCommonDir: dir })).toEqual({
      groups: [],
      overLimit: 1,
    });
  });

  it("gives undefined when the file is missing", async () => {
    const dir = temp.make();
    expect(await readSavedPendingGroups({ gitCommonDir: dir })).toBeUndefined();
    await openCache({ gitCommonDir: dir }, createCacheKey([]));
    expect(await readSavedPendingGroups({ gitCommonDir: dir })).toBeUndefined();
  });

  it("gives undefined for damaged JSON and an old format", async () => {
    const dir = await savedCache();
    const file = pendingFile(dir);
    writeFileSync(file, '{"groups":[');
    expect(await readSavedPendingGroups({ gitCommonDir: dir })).toBeUndefined();
    writeFileSync(file, '{"groups":[{"id":"a-b","words":["a","b"]}]}');
    expect(await readSavedPendingGroups({ gitCommonDir: dir })).toBeUndefined();
  });

  it.skipIf(isWindows)(
    "does not follow a pending.json that is a link",
    async () => {
      const dir = temp.make();
      mkdirSync(join(dir, "tulis"), { recursive: true });
      const outside = temp.make();
      const secret = join(outside, "secret.json");
      writeFileSync(secret, GOOD);
      symlinkSync(secret, pendingFile(dir));

      // Control: a plain read through the link finds the outside file.
      expect(readFileSync(pendingFile(dir), "utf8")).toBe(GOOD);
      expect(
        await problemOf(
          () => readSavedPendingGroups({ gitCommonDir: dir }),
          CacheError,
        ),
      ).toBe("not-a-real-folder");
      expect(readFileSync(secret, "utf8")).toBe(GOOD);
    },
  );

  it("does not follow a tulis folder that is a link", async () => {
    const dir = await savedCache();
    const outside = temp.make();
    writeFileSync(join(outside, "pending.json"), GOOD);
    rmSync(join(dir, "tulis"), { recursive: true });
    symlinkSync(outside, join(dir, "tulis"), "junction");

    expect(readFileSync(pendingFile(dir), "utf8")).toBe(GOOD);
    expect(
      await problemOf(
        () => readSavedPendingGroups({ gitCommonDir: dir }),
        CacheError,
      ),
    ).toBe("not-a-real-folder");
  });
});
