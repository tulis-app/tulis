import {
  readFileSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type {
  PendingGroup,
  PendingGroups,
} from "../discovery/pending-types.js";
import { problemOf } from "../test-support/problem-of.js";
import { createTempFolders } from "../test-support/temp-folders.js";
import { CacheError } from "./cache-error.js";
import { createCacheKey } from "./cache-key.js";
import { openCache, type OpenCache } from "./open-cache.js";
import { readPendingGroups, writePendingGroups } from "./pending-state.js";

const isWindows = process.platform === "win32";
const temp = createTempFolders("tulis-pends-");
const key = createCacheKey([]);

const GROUP =
  '{"id":"click-select","words":["click","select"],"templates":{"templatePairs":2,"docs":2,"examples":[]},"history":null}';
const GOOD = `{"groups":[${GROUP}],"overLimit":0}`;
const TAP_TOUCH: PendingGroup = {
  id: "tap-touch",
  words: ["tap", "touch"],
  templates: { templatePairs: 2, docs: 2, examples: [] },
  history: undefined,
};
const NEW_PENDING: PendingGroups = { groups: [TAP_TOUCH], overLimit: 0 };

afterEach(() => {
  temp.removeAll();
});

async function newCache(): Promise<{ cache: OpenCache; dir: string }> {
  const dir = temp.make();
  return { cache: await openCache({ gitCommonDir: dir }, key), dir };
}

function cacheFolder(dir: string): string {
  return join(dir, "tulis", "cache");
}

describe("pending.json links", () => {
  it.skipIf(isWindows)(
    "does not follow a pending.json that is a link",
    async () => {
      const { cache, dir } = await newCache();
      const outside = temp.make();
      const secret = join(outside, "secret.json");
      writeFileSync(secret, GOOD);
      symlinkSync(secret, join(cacheFolder(dir), "pending.json"));

      // Control: a plain write through the link lands outside.
      writeFileSync(join(cacheFolder(dir), "pending.json"), "CHANGED");
      expect(readFileSync(secret, "utf8")).toBe("CHANGED");
      writeFileSync(secret, GOOD);

      expect(await problemOf(() => readPendingGroups(cache), CacheError)).toBe(
        "not-a-real-folder",
      );
      expect(
        await problemOf(
          () => writePendingGroups(cache, NEW_PENDING),
          CacheError,
        ),
      ).toBe("not-a-real-folder");
      expect(readFileSync(secret, "utf8")).toBe(GOOD);
    },
  );

  it("does not follow a tulis/cache folder that is a link", async () => {
    const { cache, dir } = await newCache();
    const outside = temp.make();
    writeFileSync(join(outside, "pending.json"), GOOD);
    rmSync(cacheFolder(dir), { recursive: true });
    symlinkSync(outside, cacheFolder(dir), "junction");

    // Control: a plain write through the link lands outside.
    writeFileSync(join(cacheFolder(dir), "planted"), "x");
    expect(readdirSync(outside).sort()).toEqual(["pending.json", "planted"]);
    rmSync(join(outside, "planted"));

    expect(await problemOf(() => readPendingGroups(cache), CacheError)).toBe(
      "not-a-real-folder",
    );
    expect(
      await problemOf(() => writePendingGroups(cache, NEW_PENDING), CacheError),
    ).toBe("not-a-real-folder");
    expect(readdirSync(outside)).toEqual(["pending.json"]);
    expect(readFileSync(join(outside, "pending.json"), "utf8")).toBe(GOOD);
  });
});

describe("pending.json content", () => {
  it("reads a valid hand-written file (control)", async () => {
    const { cache, dir } = await newCache();
    writeFileSync(join(cacheFolder(dir), "pending.json"), GOOD);
    expect((await readPendingGroups(cache))?.groups.map((g) => g.id)).toEqual([
      "click-select",
    ]);
  });

  it.each([
    ["a path-like id", GOOD.replace('"click-select"', '"../../etc/x"')],
    ["an id with a newline", GOOD.replace('"click-select"', '"a\\nb"')],
    ["an id with an escape", GOOD.replace('"click-select"', '"a\\u001b[31m"')],
    ["a bidi control in the id", GOOD.replace('"click-select"', '"a\\u202eb"')],
    [
      "a 65-character id",
      GOOD.replace('"click-select"', `"${"a".repeat(65)}"`),
    ],
    [
      "an id that is a prototype name",
      GOOD.replace('"click-select"', '"__proto__"'),
    ],
  ])("reads %s as undefined", async (_name, text) => {
    const { cache, dir } = await newCache();
    writeFileSync(join(cacheFolder(dir), "pending.json"), text);
    expect(await readPendingGroups(cache)).toBeUndefined();
  });

  it("reads a __proto__ key in a group as undefined and pollutes nothing", async () => {
    const { cache, dir } = await newCache();
    const group =
      '{"__proto__":{"polluted":true},"id":"a-b","words":["a","b"],"templates":null,"history":null}';
    writeFileSync(
      join(cacheFolder(dir), "pending.json"),
      `{"groups":[${group}],"overLimit":0}`,
    );
    expect(await readPendingGroups(cache)).toBeUndefined();
    expect(({} as Record<string, unknown>)["polluted"]).toBeUndefined();
  });

  it("reads oversize evidence as undefined", async () => {
    const { cache, dir } = await newCache();
    const examples = Array.from({ length: 1000 }, () => ({
      first: "a",
      second: "b",
    }));
    const group = {
      id: "a-b",
      words: ["a", "b"],
      templates: { templatePairs: 1, docs: 1, examples },
      history: null,
    };
    writeFileSync(
      join(cacheFolder(dir), "pending.json"),
      JSON.stringify({ groups: [group], overLimit: 0 }),
    );
    expect(await readPendingGroups(cache)).toBeUndefined();
  });

  it("does not let a write put a bad id in the file", async () => {
    const { cache, dir } = await newCache();
    await expect(
      writePendingGroups(cache, {
        groups: [{ ...TAP_TOUCH, id: "../x" }],
        overLimit: 0,
      }),
    ).rejects.toThrow();
    expect(readdirSync(cacheFolder(dir))).not.toContain("pending.json");
  });
});
