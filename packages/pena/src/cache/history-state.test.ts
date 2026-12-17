import { existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createTempFolders } from "../test-support/temp-folders.js";
import { createCacheKey } from "./cache-key.js";
import { readHistoryState, writeHistoryState } from "./history-state.js";
import { openCache, type OpenCache } from "./open-cache.js";

const temp = createTempFolders("tulis-hs-");
const key = createCacheKey([]);
const A = "aa".repeat(20);
const B = "bb".repeat(20);
const A256 = "aa".repeat(32);

afterEach(() => {
  temp.removeAll();
});

async function newCache(): Promise<{ cache: OpenCache; dir: string }> {
  const dir = temp.make();
  return { cache: await openCache({ gitCommonDir: dir }, key), dir };
}

function historyFile(dir: string): string {
  return join(dir, "tulis", "cache", "history.json");
}

describe("readHistoryState", () => {
  it("reads a missing file as no resume point", async () => {
    const { cache } = await newCache();
    expect(await readHistoryState(cache)).toEqual({ lastCommit: undefined });
  });

  const invalid: readonly (readonly [string, string])[] = [
    ["an extra key", JSON.stringify({ lastCommit: A, extra: 1 })],
    ["no key", "{}"],
    ["another key", JSON.stringify({ last: A })],
    ["a non-hex ID", JSON.stringify({ lastCommit: "g".repeat(40) })],
    ["an upper-case ID", JSON.stringify({ lastCommit: "AA".repeat(20) })],
    ["a short ID", JSON.stringify({ lastCommit: "abc1234" })],
    ["a 41-character ID", JSON.stringify({ lastCommit: `${A}a` })],
    ["a number", JSON.stringify({ lastCommit: 5 })],
    ["null", JSON.stringify({ lastCommit: null })],
    ["a flag", JSON.stringify({ lastCommit: "--all" })],
    ["an array", "[]"],
    ["a string", JSON.stringify(A)],
    ["null JSON", "null"],
    ["not JSON", "{nope"],
    ["over 4 KiB", `{"lastCommit":"${A}"}${" ".repeat(5000)}`],
  ];

  it.each(invalid)("reads %s as no resume point", async (_name, content) => {
    const { cache, dir } = await newCache();
    writeFileSync(historyFile(dir), content);
    expect(await readHistoryState(cache)).toEqual({ lastCommit: undefined });
  });

  it("reads a file that is not UTF-8 as no resume point", async () => {
    const { cache, dir } = await newCache();
    writeFileSync(historyFile(dir), Uint8Array.from([0x7b, 0xff, 0x7d]));
    expect(await readHistoryState(cache)).toEqual({ lastCommit: undefined });
  });

  it("control: a valid file written by hand reads back", async () => {
    const { cache, dir } = await newCache();
    writeFileSync(historyFile(dir), `{"lastCommit":"${A}"}`);
    expect(await readHistoryState(cache)).toEqual({ lastCommit: A });
  });
});

describe("writeHistoryState", () => {
  it("writes exactly the one key and reads it back", async () => {
    const { cache, dir } = await newCache();
    await writeHistoryState(cache, { lastCommit: A });
    expect(readFileSync(historyFile(dir), "utf8")).toBe(
      `{"lastCommit":"${A}"}`,
    );
    expect(await readHistoryState(cache)).toEqual({ lastCommit: A });
  });

  it("accepts a 64-character ID and replaces an earlier file", async () => {
    const { cache, dir } = await newCache();
    await writeHistoryState(cache, { lastCommit: B });
    await writeHistoryState(cache, { lastCommit: A256 });
    expect(await readHistoryState(cache)).toEqual({ lastCommit: A256 });
    expect(readdirSync(join(dir, "tulis", "cache")).sort()).toEqual([
      "history.json",
      "key.json",
    ]);
  });

  it.each(["", "nope", "AA".repeat(20), "--all", `${A}\n`, "a".repeat(41)])(
    "refuses %j and writes nothing",
    async (bad) => {
      const { cache, dir } = await newCache();
      await expect(
        writeHistoryState(cache, { lastCommit: bad }),
      ).rejects.toThrow(Error);
      expect(existsSync(historyFile(dir))).toBe(false);
    },
  );
});
