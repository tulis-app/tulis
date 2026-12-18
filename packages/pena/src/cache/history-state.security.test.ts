import {
  readFileSync,
  readdirSync,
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
import { readHistoryState, writeHistoryState } from "./history-state.js";
import { openCache, type OpenCache } from "./open-cache.js";

const isWindows = process.platform === "win32";
const temp = createTempFolders("tulis-hss-");
const key = createCacheKey([]);
const A = "aa".repeat(20);
const HASH = "ab".repeat(32);
const EMPTY = {
  groups: [],
  candidates: [],
  pairsOverLimit: 0,
  inCode: 0,
  inMarkup: 0,
};
const GOOD = JSON.stringify({
  lastCommit: A,
  docSettingsHash: HASH,
  swaps: EMPTY,
});
const NEW_STATE = {
  lastCommit: "bb".repeat(20),
  docSettingsHash: HASH,
  swaps: EMPTY,
};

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

describe("history.json links", () => {
  it.skipIf(isWindows)(
    "does not follow a history.json that is a link",
    async () => {
      const { cache, dir } = await newCache();
      const outside = temp.make();
      const secret = join(outside, "secret.json");
      writeFileSync(secret, GOOD);
      symlinkSync(secret, join(cacheFolder(dir), "history.json"));

      // Control: a plain write through the link lands outside.
      writeFileSync(join(cacheFolder(dir), "history.json"), "CHANGED");
      expect(readFileSync(secret, "utf8")).toBe("CHANGED");
      writeFileSync(secret, GOOD);

      expect(await problemOf(() => readHistoryState(cache), CacheError)).toBe(
        "not-a-real-folder",
      );
      expect(
        await problemOf(() => writeHistoryState(cache, NEW_STATE), CacheError),
      ).toBe("not-a-real-folder");
      expect(readFileSync(secret, "utf8")).toBe(GOOD);
    },
  );

  it("does not follow a tulis/cache folder that is a link", async () => {
    const { cache, dir } = await newCache();
    const outside = temp.make();
    writeFileSync(join(outside, "history.json"), GOOD);
    rmSync(cacheFolder(dir), { recursive: true });
    symlinkSync(outside, cacheFolder(dir), "junction");

    // Control: a plain write through the link lands outside.
    writeFileSync(join(cacheFolder(dir), "planted"), "x");
    expect(readdirSync(outside).sort()).toEqual(["history.json", "planted"]);
    rmSync(join(outside, "planted"));

    expect(await problemOf(() => readHistoryState(cache), CacheError)).toBe(
      "not-a-real-folder",
    );
    expect(
      await problemOf(() => writeHistoryState(cache, NEW_STATE), CacheError),
    ).toBe("not-a-real-folder");
    expect(readdirSync(outside)).toEqual(["history.json"]);
    expect(readFileSync(join(outside, "history.json"), "utf8")).toBe(GOOD);
  });
});

describe("history.json content", () => {
  function candidateText(extra: string): string {
    return (
      '{"lastCommit":"' +
      A +
      '","docSettingsHash":"' +
      HASH +
      '","swaps":{"groups":[],"candidates":[{' +
      extra +
      '"words":["a","b"],"directions":[{"from":"a","to":"b","swaps":1,"commits":1,"newestTime":0}],"commits":1,"examples":[]}],"pairsOverLimit":0,"inCode":0,"inMarkup":0}}'
    );
  }

  it("reads a valid hand-written candidate (control)", async () => {
    const { cache, dir } = await newCache();
    writeFileSync(join(cacheFolder(dir), "history.json"), candidateText(""));
    expect((await readHistoryState(cache))?.swaps.candidates).toHaveLength(1);
  });

  it("reads a __proto__ key in a stored candidate as undefined", async () => {
    const { cache, dir } = await newCache();
    writeFileSync(
      join(cacheFolder(dir), "history.json"),
      candidateText('"__proto__":{"polluted":true},'),
    );
    expect(await readHistoryState(cache)).toBeUndefined();
    expect(({} as Record<string, unknown>)["polluted"]).toBeUndefined();
  });

  it("reads a __proto__ key in a stored group as undefined", async () => {
    const { cache, dir } = await newCache();
    const group =
      '{"__proto__":{"polluted":true},"groupId":"g","directions":[{"from":"a","to":"b","swaps":1,"commits":1,"newestTime":0}],"commits":1,"examples":[]}';
    writeFileSync(
      join(cacheFolder(dir), "history.json"),
      `{"lastCommit":"${A}","docSettingsHash":"${HASH}","swaps":{"groups":[${group}],"candidates":[],"pairsOverLimit":0,"inCode":0,"inMarkup":0}}`,
    );
    expect(await readHistoryState(cache)).toBeUndefined();
    expect(({} as Record<string, unknown>)["polluted"]).toBeUndefined();
  });

  it("reads a file over 32 MiB as undefined", async () => {
    const { cache, dir } = await newCache();
    writeFileSync(
      join(cacheFolder(dir), "history.json"),
      `${GOOD}${" ".repeat(32 * 1024 * 1024)}`,
    );
    expect(await readHistoryState(cache)).toBeUndefined();
  });
});
