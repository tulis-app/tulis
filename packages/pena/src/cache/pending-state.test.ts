import { readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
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
import {
  PENDING_PATH,
  readPendingGroups,
  writePendingGroups,
} from "./pending-state.js";

const temp = createTempFolders("tulis-pend-");
const key = createCacheKey([]);
const A = "aa".repeat(20);

afterEach(() => {
  temp.removeAll();
});

async function newCache(): Promise<{ cache: OpenCache; dir: string }> {
  const dir = temp.make();
  return { cache: await openCache({ gitCommonDir: dir }, key), dir };
}

function pendingFile(dir: string): string {
  return join(dir, ...PENDING_PATH);
}

const BOTH: PendingGroup = {
  id: "click-select",
  words: ["click", "select"],
  templates: {
    templatePairs: 2,
    docs: 5,
    examples: [
      { first: "Click the {UI} button.", second: "Select the {UI} button." },
    ],
  },
  history: {
    directions: [
      { from: "click", to: "select", swaps: 2, commits: 2, newestTime: 10 },
    ],
    commits: 2,
    examples: [{ commit: A, path: "docs/a.md", line: 4 }],
  },
};

const TEMPLATES_ONLY: PendingGroup = {
  id: "tap-touch",
  words: ["tap", "touch"],
  templates: { templatePairs: 3, docs: 3, examples: [] },
  history: undefined,
};

const FULL: PendingGroups = { groups: [BOTH, TEMPLATES_ONLY], overLimit: 4 };

/** The stored JSON of FULL, to change one part. */
function stored(): { groups: Record<string, unknown>[]; overLimit: number } {
  return JSON.parse(
    JSON.stringify({
      groups: [{ ...BOTH }, { ...TEMPLATES_ONLY, history: null }],
      overLimit: 4,
    }),
  ) as { groups: Record<string, unknown>[]; overLimit: number };
}

describe("pending groups round trip", () => {
  it("reads a missing file as undefined", async () => {
    const { cache } = await newCache();
    expect(await readPendingGroups(cache)).toBeUndefined();
  });

  it("round-trips groups with and without each kind of evidence", async () => {
    const { cache } = await newCache();
    await writePendingGroups(cache, FULL);
    expect(await readPendingGroups(cache)).toEqual(FULL);
  });

  it("round-trips an empty list", async () => {
    const { cache } = await newCache();
    const empty = { groups: [], overLimit: 0 };
    await writePendingGroups(cache, empty);
    expect(await readPendingGroups(cache)).toEqual(empty);
  });

  it("writes null for evidence that is not there and exactly the two keys", async () => {
    const { cache, dir } = await newCache();
    await writePendingGroups(cache, FULL);
    const parsed = JSON.parse(readFileSync(pendingFile(dir), "utf8")) as {
      groups: Record<string, unknown>[];
    };
    expect(Object.keys(parsed)).toEqual(["groups", "overLimit"]);
    expect(parsed.groups[1]?.["history"]).toBeNull();
    expect(Object.keys(parsed.groups[1] ?? {})).toEqual([
      "id",
      "words",
      "templates",
      "history",
    ]);
  });

  it("replaces an earlier file and leaves no other file behind", async () => {
    const { cache, dir } = await newCache();
    await writePendingGroups(cache, FULL);
    await writePendingGroups(cache, { groups: [TEMPLATES_ONLY], overLimit: 0 });
    expect((await readPendingGroups(cache))?.groups).toHaveLength(1);
    expect(readdirSync(join(dir, "tulis")).sort()).toEqual([
      "cache",
      "pending.json",
    ]);
    expect(readdirSync(join(dir, "tulis", "cache"))).toEqual(["key.json"]);
  });

  it("makes the tulis folder when it is missing", async () => {
    const { cache, dir } = await newCache();
    rmSync(join(dir, "tulis"), { recursive: true });
    await writePendingGroups(cache, FULL);
    expect(readdirSync(join(dir, "tulis"))).toEqual(["pending.json"]);
    expect((await readPendingGroups(cache))?.groups).toHaveLength(2);
  });

  it("refuses a group id that is not valid and writes nothing", async () => {
    const { cache, dir } = await newCache();
    for (const id of [
      "",
      "Click",
      "a b",
      "../x",
      "a--b",
      "-a",
      "x".repeat(65),
    ]) {
      await expect(
        writePendingGroups(cache, {
          groups: [{ ...TEMPLATES_ONLY, id }],
          overLimit: 0,
        }),
      ).rejects.toThrow();
    }
    expect(readdirSync(join(dir, "tulis"))).not.toContain("pending.json");
  });
});

describe("reading a file that is not right", () => {
  it("control: the stored form of FULL reads back", async () => {
    const { cache, dir } = await newCache();
    writeFileSync(pendingFile(dir), JSON.stringify(stored()));
    expect(await readPendingGroups(cache)).toEqual(FULL);
  });

  function withGroup(change: Record<string, unknown>): unknown {
    const value = stored();
    value.groups[0] = { ...value.groups[0], ...change };
    return value;
  }

  const bad: readonly (readonly [string, unknown])[] = [
    ["an extra top-level key", { ...stored(), extra: 1 }],
    ["a missing overLimit", { groups: [] }],
    ["a missing groups", { overLimit: 0 }],
    ["groups not a list", { groups: {}, overLimit: 0 }],
    ["a negative overLimit", { ...stored(), overLimit: -1 }],
    ["a fractional overLimit", { ...stored(), overLimit: 1.5 }],
    ["an extra group key", withGroup({ extra: 1 })],
    ["a missing group key", withGroup({ history: undefined })],
    ["an upper-case id", withGroup({ id: "Click-Select" })],
    ["an id with a slash", withGroup({ id: "a/b" })],
    ["an id with a space", withGroup({ id: "click select" })],
    ["an id with a double hyphen", withGroup({ id: "a--b" })],
    ["an id over 64 characters", withGroup({ id: "a".repeat(65) })],
    ["an empty id", withGroup({ id: "" })],
    ["a number as id", withGroup({ id: 5 })],
    ["words in the wrong order", withGroup({ words: ["select", "click"] })],
    ["equal words", withGroup({ words: ["a", "a"] })],
    ["three words", withGroup({ words: ["a", "b", "c"] })],
    ["a word with a NUL", withGroup({ words: ["a\u0000", "b"] })],
    [
      "a word over 200 characters",
      withGroup({ words: ["a", "b".repeat(201)] }),
    ],
    ["no evidence at all", withGroup({ templates: null, history: null })],
    ["templates as a string", withGroup({ templates: "x" })],
    [
      "templates with an extra key",
      withGroup({
        templates: { templatePairs: 1, docs: 1, examples: [], x: 1 },
      }),
    ],
    [
      "templatePairs zero",
      withGroup({ templates: { templatePairs: 0, docs: 1, examples: [] } }),
    ],
    [
      "more examples than allowed",
      withGroup({
        templates: {
          templatePairs: 1,
          docs: 1,
          examples: Array.from({ length: 4 }, () => ({
            first: "a",
            second: "b",
          })),
        },
      }),
    ],
    [
      "an example text over 500 characters",
      withGroup({
        templates: {
          templatePairs: 1,
          docs: 1,
          examples: [{ first: "a".repeat(501), second: "b" }],
        },
      }),
    ],
    ["bad history", withGroup({ history: { commits: 1 } })],
    [
      "history with an unsafe commit id",
      withGroup({
        history: {
          directions: [
            { from: "a", to: "b", swaps: 1, commits: 1, newestTime: 0 },
          ],
          commits: 1,
          examples: [{ commit: "--all", path: "a.md", line: 1 }],
        },
      }),
    ],
    [
      "a duplicate id",
      {
        groups: [
          stored().groups[0],
          { ...stored().groups[0], words: ["x", "y"] },
        ],
        overLimit: 0,
      },
    ],
    [
      "a duplicate pair of words",
      {
        groups: [stored().groups[0], { ...stored().groups[0], id: "other" }],
        overLimit: 0,
      },
    ],
    [
      "more groups than the limit",
      {
        groups: Array.from({ length: 501 }, (_, i) => ({
          id: `g${String(i)}`,
          words: [
            `a${String(i).padStart(4, "0")}`,
            `b${String(i).padStart(4, "0")}`,
          ],
          templates: { templatePairs: 1, docs: 1, examples: [] },
          history: null,
        })),
        overLimit: 0,
      },
    ],
    ["an array", []],
    ["null", null],
    ["a string", "x"],
  ];

  it.each(bad)("reads %s as undefined", async (_name, value) => {
    const { cache, dir } = await newCache();
    writeFileSync(pendingFile(dir), JSON.stringify(value));
    expect(await readPendingGroups(cache)).toBeUndefined();
  });

  it("reads damaged JSON and a file that is not UTF-8 as undefined", async () => {
    const { cache, dir } = await newCache();
    writeFileSync(pendingFile(dir), "{nope");
    expect(await readPendingGroups(cache)).toBeUndefined();
    writeFileSync(pendingFile(dir), Uint8Array.from([0x7b, 0xff, 0x7d]));
    expect(await readPendingGroups(cache)).toBeUndefined();
  });

  it("takes exactly the group limit", async () => {
    const { cache, dir } = await newCache();
    const groups = Array.from({ length: 500 }, (_, i) => ({
      id: `g${String(i)}`,
      words: [
        `a${String(i).padStart(4, "0")}`,
        `b${String(i).padStart(4, "0")}`,
      ],
      templates: { templatePairs: 1, docs: 1, examples: [] },
      history: null,
    }));
    writeFileSync(pendingFile(dir), JSON.stringify({ groups, overLimit: 0 }));
    expect((await readPendingGroups(cache))?.groups).toHaveLength(500);
  });
});

describe("the size cap", () => {
  it("throws CacheError too-large over 8 MiB and keeps the old file", async () => {
    const { cache, dir } = await newCache();
    await writePendingGroups(cache, FULL);
    const before = readFileSync(pendingFile(dir), "utf8");
    // 500 groups with 1,000 directions each is far over 8 MiB.
    const direction = (i: number) => ({
      from: `from${String(i)}${"x".repeat(150)}`,
      to: `to${String(i)}${"y".repeat(150)}`,
      swaps: 1,
      commits: 1,
      newestTime: 0,
    });
    const heavy: PendingGroup[] = Array.from({ length: 40 }, (_, g) => ({
      id: `heavy${String(g)}`,
      words: [
        `a${String(g).padStart(3, "0")}`,
        `b${String(g).padStart(3, "0")}`,
      ],
      templates: undefined,
      history: {
        directions: Array.from({ length: 1000 }, (_, i) => direction(i)),
        commits: 1,
        examples: [],
      },
    }));
    expect(
      await problemOf(
        () => writePendingGroups(cache, { groups: heavy, overLimit: 0 }),
        CacheError,
      ),
    ).toBe("too-large");
    expect(readFileSync(pendingFile(dir), "utf8")).toBe(before);
  });

  it("reads a file over 8 MiB as undefined", async () => {
    const { cache, dir } = await newCache();
    writeFileSync(pendingFile(dir), " ".repeat(8 * 1024 * 1024 + 1));
    expect(await readPendingGroups(cache)).toBeUndefined();
  });
});
