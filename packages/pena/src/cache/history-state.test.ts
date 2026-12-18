import { existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { SwapResult } from "../history/history-model.js";
import { problemOf } from "../test-support/problem-of.js";
import { createTempFolders } from "../test-support/temp-folders.js";
import { CacheError } from "./cache-error.js";
import { createCacheKey } from "./cache-key.js";
import {
  readHistoryState,
  writeHistoryState,
  type HistoryState,
} from "./history-state.js";
import { openCache, type OpenCache } from "./open-cache.js";

const temp = createTempFolders("tulis-hs-");
const key = createCacheKey([]);
const A = "aa".repeat(20);
const B = "bb".repeat(20);
const A256 = "aa".repeat(32);
const HASH = "ab".repeat(32);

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

const EMPTY: SwapResult = {
  groups: [],
  candidates: [],
  pairsOverLimit: 0,
  inCode: 0,
  inMarkup: 0,
};

const FULL: SwapResult = {
  groups: [
    {
      groupId: "login",
      directions: [
        { from: "login", to: "log in", swaps: 3, commits: 2, newestTime: 1700 },
      ],
      commits: 2,
      examples: [
        { commit: A, path: "docs/a.md", line: 4 },
        { commit: B, path: "docs/b.md", line: 9 },
      ],
    },
  ],
  candidates: [
    {
      words: ["alpha", "beta"],
      directions: [
        { from: "beta", to: "alpha", swaps: 1, commits: 1, newestTime: 0 },
      ],
      commits: 1,
      examples: [{ commit: A, path: "docs/c.md", line: 1 }],
    },
  ],
  pairsOverLimit: 7,
  inCode: 5,
  inMarkup: 3,
};

function state(swaps: SwapResult = EMPTY, lastCommit = A): HistoryState {
  return { lastCommit, docSettingsHash: HASH, swaps };
}

function fileText(change: Record<string, unknown>): string {
  return JSON.stringify({
    lastCommit: A,
    docSettingsHash: HASH,
    swaps: EMPTY,
    ...change,
  });
}

describe("readHistoryState", () => {
  it("reads a missing file as undefined", async () => {
    const { cache } = await newCache();
    expect(await readHistoryState(cache)).toBeUndefined();
  });

  // This is how evidence stored before markup was left out is dropped: the
  // stored result has no inMarkup count, so it reads as nothing stored and the
  // next pass reads the history again from the start.
  it("reads a file whose swaps have no inMarkup count as undefined", async () => {
    const { cache, dir } = await newCache();
    const oldSwaps = { ...EMPTY, inMarkup: undefined };
    writeFileSync(historyFile(dir), fileText({ swaps: oldSwaps }));
    expect(await readHistoryState(cache)).toBeUndefined();
  });

  it("reads an old-format file (only lastCommit) as undefined", async () => {
    const { cache, dir } = await newCache();
    writeFileSync(historyFile(dir), `{"lastCommit":"${A}"}`);
    expect(await readHistoryState(cache)).toBeUndefined();
  });

  const invalid: readonly (readonly [string, string])[] = [
    ["an extra top-level key", fileText({ extra: 1 })],
    [
      "a missing swaps key",
      JSON.stringify({ lastCommit: A, docSettingsHash: HASH, other: 1 }),
    ],
    ["a missing hash", JSON.stringify({ lastCommit: A, swaps: EMPTY })],
    ["a short commit", fileText({ lastCommit: "abc1234" })],
    ["an upper-case commit", fileText({ lastCommit: "AA".repeat(20) })],
    ["a flag as commit", fileText({ lastCommit: "--all" })],
    ["a number as commit", fileText({ lastCommit: 5 })],
    ["a short hash", fileText({ docSettingsHash: "ab".repeat(31) })],
    ["an upper-case hash", fileText({ docSettingsHash: "AB".repeat(32) })],
    ["a non-hex hash", fileText({ docSettingsHash: "zz".repeat(32) })],
    ["a number as hash", fileText({ docSettingsHash: 1 })],
    ["bad swaps", fileText({ swaps: { groups: [] } })],
    ["null swaps", fileText({ swaps: null })],
    ["an array", "[]"],
    ["a string", JSON.stringify(A)],
    ["null JSON", "null"],
    ["damaged JSON", "{nope"],
  ];

  it.each(invalid)("reads %s as undefined", async (_name, content) => {
    const { cache, dir } = await newCache();
    writeFileSync(historyFile(dir), content);
    expect(await readHistoryState(cache)).toBeUndefined();
  });

  it("reads a file that is not UTF-8 as undefined", async () => {
    const { cache, dir } = await newCache();
    writeFileSync(historyFile(dir), Uint8Array.from([0x7b, 0xff, 0x7d]));
    expect(await readHistoryState(cache)).toBeUndefined();
  });

  it("control: a valid file written by hand reads back", async () => {
    const { cache, dir } = await newCache();
    writeFileSync(historyFile(dir), fileText({}));
    expect(await readHistoryState(cache)).toEqual(state());
  });
});

describe("writeHistoryState", () => {
  it("round-trips a full state", async () => {
    const { cache } = await newCache();
    await writeHistoryState(cache, state(FULL));
    expect(await readHistoryState(cache)).toEqual(state(FULL));
  });

  it("writes exactly the three keys", async () => {
    const { cache, dir } = await newCache();
    await writeHistoryState(cache, state(FULL));
    const parsed = JSON.parse(readFileSync(historyFile(dir), "utf8")) as Record<
      string,
      unknown
    >;
    expect(Object.keys(parsed)).toEqual([
      "lastCommit",
      "docSettingsHash",
      "swaps",
    ]);
  });

  it("accepts a 64-character ID and replaces an earlier file", async () => {
    const { cache, dir } = await newCache();
    await writeHistoryState(cache, state(EMPTY, B));
    await writeHistoryState(cache, state(EMPTY, A256));
    expect(await readHistoryState(cache)).toEqual(state(EMPTY, A256));
    expect(readdirSync(join(dir, "tulis", "cache")).sort()).toEqual([
      "history.json",
      "key.json",
    ]);
  });

  it.each(["", "nope", "AA".repeat(20), "--all", `${A}\n`, "a".repeat(41)])(
    "refuses the commit %j and writes nothing",
    async (bad) => {
      const { cache, dir } = await newCache();
      await expect(writeHistoryState(cache, state(EMPTY, bad))).rejects.toThrow(
        Error,
      );
      expect(existsSync(historyFile(dir))).toBe(false);
    },
  );

  it.each(["", "ab".repeat(31), "AB".repeat(32), "zz".repeat(32), `${HASH}a`])(
    "refuses the hash %j and writes nothing",
    async (bad) => {
      const { cache, dir } = await newCache();
      await expect(
        writeHistoryState(cache, { ...state(), docSettingsHash: bad }),
      ).rejects.toThrow(Error);
      expect(existsSync(historyFile(dir))).toBe(false);
    },
  );

  it("throws CacheError too-large over 32 MiB and keeps the old file", async () => {
    const { cache, dir } = await newCache();
    await writeHistoryState(cache, state(FULL));
    const before = readFileSync(historyFile(dir), "utf8");

    // 3,000 pairs of 3 examples with 4,096-character paths: about 37 MB.
    const path = "p".repeat(4096);
    const examples = Array.from({ length: 3 }, () => ({
      commit: A,
      path,
      line: 1,
    }));
    const candidates = Array.from({ length: 3000 }, (_, i) => ({
      words: [`a${String(i)}`, `b${String(i)}`] as const,
      directions: [{ from: "a", to: "b", swaps: 1, commits: 1, newestTime: 0 }],
      commits: 1,
      examples,
    }));
    const big = state({ ...EMPTY, candidates });
    expect(
      await problemOf(() => writeHistoryState(cache, big), CacheError),
    ).toBe("too-large");
    expect(readFileSync(historyFile(dir), "utf8")).toBe(before);
    expect(readdirSync(join(dir, "tulis", "cache")).sort()).toEqual([
      "history.json",
      "key.json",
    ]);
  }, 30_000);
});
