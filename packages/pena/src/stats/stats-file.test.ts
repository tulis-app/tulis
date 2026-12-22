import { mkdirSync, readFileSync, truncateSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { createTestRepo, type TestRepo } from "@tulis/testkit";
import { afterEach, describe, expect, it, vi } from "vitest";
import { writeCacheText } from "../cache/cache-file.js";
import { createCacheKey } from "../cache/cache-key.js";
import { findCacheLocation } from "../cache/cache-location.js";
import { openCache } from "../cache/open-cache.js";
import { isCheckId } from "../check-id.js";
import type { VariantGroup } from "../config/variants-types.js";
import { knownCheckNames } from "../extract/known-check-names.js";
import { findGit } from "../git/find-git.js";
import { createGitRunner } from "../git/git-runner.js";
import type * as SafeFile from "../paths/safe-file.js";
import { loadSeedGroups } from "../terms/seed-groups.js";
import { createTempFolders } from "../test-support/temp-folders.js";
import { readStats, recordStats, STATS_PATH } from "./stats-file.js";
import type { StatsEvent } from "./stats-model.js";

const durableWrites = vi.hoisted((): boolean[] => []);
vi.mock("../paths/safe-file.js", async (importOriginal) => {
  const original = await importOriginal<typeof SafeFile>();
  return {
    ...original,
    writeFileAtomic: (...args: Parameters<typeof original.writeFileAtomic>) => {
      durableWrites.push(args[4]?.durable ?? true);
      return original.writeFileAtomic(...args);
    },
  };
});

const SHIPPED: VariantGroup = {
  kind: "synonym",
  id: "sign-in",
  variants: ["sign in", "log in"],
  source: "seed",
};
const DAY = "2026-03-10";
const temp = createTempFolders("tulis-stats-");
const repos: TestRepo[] = [];

afterEach(() => {
  for (const repo of repos.splice(0)) repo.cleanup();
  temp.removeAll();
  durableWrites.length = 0;
});

function record(
  dir: string,
  event: StatsEvent,
  day: string = DAY,
): Promise<"saved" | "newer"> {
  return recordStats({
    location: { gitCommonDir: dir },
    seeds: [SHIPPED],
    day,
    event,
  });
}

function read(dir: string): ReturnType<typeof readStats> {
  return readStats({ gitCommonDir: dir });
}

function statsFile(dir: string): string {
  return join(dir, ...STATS_PATH);
}

function plant(dir: string, text: string): void {
  mkdirSync(dirname(statsFile(dir)), { recursive: true });
  writeFileSync(statsFile(dir), text);
}

const COUNTS = { strong: 1, hint: 2, fixed: 3, dismissed: 4 };

/** A valid stored file, to change one part of. */
const STORED = {
  version: 1,
  firstDay: "2026-03-01",
  lastDay: DAY,
  daysUsed: 2,
  checkRuns: 3,
  pagesChecked: 4,
  pagesWithoutFlags: 1,
  fixPreviews: 1,
  fixesSaved: 1,
  pairsAccepted: 1,
  pairsRejected: 1,
  lastIndex: { elapsedMs: 20, docs: 5 },
  checks: { "term.sign-in": COUNTS },
  teamGroups: COUNTS,
};

const GOOD = JSON.stringify(STORED);

function changed(change: Record<string, unknown>): string {
  return JSON.stringify({ ...STORED, ...change });
}

describe("readStats and recordStats", () => {
  it("reads a missing file as missing", async () => {
    expect(await read(temp.make())).toEqual({ kind: "missing" });
  });

  it("reads a valid hand-written file (control)", async () => {
    const dir = temp.make();
    plant(dir, GOOD);
    expect(await read(dir)).toEqual({
      kind: "found",
      stats: {
        ...STORED,
        version: undefined,
        checks: new Map([["term.sign-in", COUNTS]]),
      },
    });
  });

  it("round-trips what it records, in a fixed field and name order", async () => {
    const dir = temp.make();
    const flags = [
      { check: "term.sign-in", level: "strong" as const },
      { check: "code.fence", level: "hint" as const },
    ];
    expect(await record(dir, { kind: "check", pages: [flags] })).toBe("saved");
    await record(dir, { kind: "index", elapsedMs: 7, docs: 3 }, "2026-03-11");

    const found = await read(dir);
    const zero = { strong: 0, hint: 0, fixed: 0, dismissed: 0 };
    expect(found).toEqual({
      kind: "found",
      stats: {
        firstDay: DAY,
        lastDay: "2026-03-11",
        daysUsed: 2,
        checkRuns: 1,
        pagesChecked: 1,
        pagesWithoutFlags: 0,
        fixPreviews: 0,
        fixesSaved: 0,
        pairsAccepted: 0,
        pairsRejected: 0,
        lastIndex: { elapsedMs: 7, docs: 3 },
        checks: new Map([
          ["code.fence", { ...zero, hint: 1 }],
          ["term.sign-in", { ...zero, strong: 1 }],
        ]),
        teamGroups: zero,
      },
    });
    const text = readFileSync(statsFile(dir), "utf8");
    expect(text.startsWith('{\n  "version": 1,\n  "firstDay"')).toBe(true);
    expect(Object.keys(JSON.parse(text) as object)).toEqual(
      Object.keys(STORED),
    );
    expect(text.indexOf("code.fence")).toBeLessThan(
      text.indexOf("term.sign-in"),
    );
  });

  it("writes no lastIndex as null", async () => {
    const dir = temp.make();
    await record(dir, { kind: "fix-preview" });
    expect(readFileSync(statsFile(dir), "utf8")).toContain('"lastIndex": null');
    expect((await read(dir)).kind).toBe("found");
  });

  it("never writes the name of a team's own group", async () => {
    const dir = temp.make();
    await record(dir, {
      kind: "check",
      pages: [[{ check: "term.acme-cloud", level: "strong" }]],
    });
    await record(dir, {
      kind: "fix-saved",
      fixedByCheck: new Map([["term.acme-cloud", 1]]),
    });
    await record(dir, { kind: "dismiss", check: "term.acme-cloud" });
    expect(readFileSync(statsFile(dir), "utf8")).not.toContain("acme");
    expect(await read(dir)).toMatchObject({
      stats: { teamGroups: { strong: 1, hint: 0, fixed: 1, dismissed: 1 } },
    });
  });

  it.each([
    ["term.sign-in.verb", "term.sign-in"],
    ["term.sign-in.noun", "term.sign-in"],
    ["term.sign-in.before-noun", "term.sign-in"],
    ["term.sign-in.elsewhere", "term.sign-in"],
    ["term.setup", "term.setup.verb"],
    ["term.drop-down", "term.drop-down.elsewhere"],
  ])(
    "counts %s with the team's groups when only %s ships",
    async (teamName, shippedName) => {
      // A team group may reuse a shipped ID but be of another kind.
      const seeds: readonly VariantGroup[] = [
        SHIPPED,
        {
          kind: "verb-noun",
          id: "setup",
          noun: "setup",
          verb: "set up",
          source: "seed",
        },
        {
          kind: "synonym",
          id: "drop-down",
          variants: ["drop-down", "drop down"],
          source: "seed",
        },
      ];
      const dir = temp.make();
      const location = { gitCommonDir: dir };
      for (const check of [teamName, shippedName]) {
        const event: StatsEvent = { kind: "dismiss", check };
        await recordStats({ location, seeds, day: DAY, event });
      }
      const once = { strong: 0, hint: 0, fixed: 0, dismissed: 1 };
      expect(await read(dir)).toMatchObject({
        stats: { checks: new Map([[shippedName, once]]), teamGroups: once },
      });
      expect(readFileSync(statsFile(dir), "utf8")).not.toContain(
        `"${teamName}"`,
      );
    },
  );

  it("flushes the file to disk", async () => {
    await record(temp.make(), { kind: "fix-preview" });
    expect(durableWrites).toEqual([true]);
  });

  it("leaves other cache writes unflushed, which is much faster", async () => {
    const cache = { location: { gitCommonDir: temp.make() } };
    await writeCacheText(cache, ["tulis", "other.json"], "{}", 10);
    expect(durableWrites).toEqual([false]);
  });

  it.each([
    ["version 2", changed({ version: 2 })],
    ["a newer version with another shape", '{"version":9,"more":[1]}'],
  ])("leaves %s untouched", async (_name, text) => {
    const dir = temp.make();
    plant(dir, text);
    expect(await read(dir)).toEqual({ kind: "newer" });
    expect(await record(dir, { kind: "fix-preview" })).toBe("newer");
    expect(readFileSync(statsFile(dir), "utf8")).toBe(text);
  });

  const { checkRuns, ...withoutCheckRuns } = STORED;
  const manyNames = Object.fromEntries(
    Array.from({ length: 5001 }, (_, i) => [`term.n${String(i)}`, COUNTS]),
  );

  it.each([
    ["bad JSON", "{"],
    ["a list", "[]"],
    ["null", "null"],
    ["an extra key", changed({ extra: 1 })],
    ["a missing key", JSON.stringify(withoutCheckRuns)],
    ["version 0", changed({ version: 0 })],
    ["a fraction as version", changed({ version: 1.5 })],
    ["a text version", changed({ version: "2" })],
    ["a negative count", changed({ checkRuns: -checkRuns })],
    ["a fraction", changed({ pagesChecked: 1.5 })],
    ["a count past the safe range", changed({ fixesSaved: 2 ** 53 })],
    ["no days used", changed({ daysUsed: 0 })],
    ["a day that does not exist", changed({ lastDay: "2026-04-31" })],
    ["29 February in a common year", changed({ firstDay: "2026-02-29" })],
    ["a February day that does not exist", changed({ firstDay: "2026-02-30" })],
    ["a month as a day", changed({ firstDay: "2026-03" })],
    ["a day in another form", changed({ firstDay: "2026-3-1" })],
    ["a first day after the last", changed({ firstDay: "2026-04-01" })],
    ["a bad lastIndex", changed({ lastIndex: { elapsedMs: 1 } })],
    ["a bad check name", changed({ checks: { "Term Sign": COUNTS } })],
    ["a __proto__ check name", GOOD.replace('"term.sign-in"', '"__proto__"')],
    ["checks as a list", changed({ checks: [] })],
    [
      "an extra key in a check",
      changed({ checks: { "term.sign-in": { ...COUNTS, more: 1 } } }),
    ],
    ["bad team counts", changed({ teamGroups: { ...COUNTS, hint: -1 } })],
    ["too many names", changed({ checks: manyNames })],
  ])("reads %s as damaged and starts from zero", async (_name, text) => {
    const dir = temp.make();
    plant(dir, text);
    expect(await read(dir)).toEqual({ kind: "damaged" });
    expect(await record(dir, { kind: "fix-preview" })).toBe("saved");
    expect(await read(dir)).toMatchObject({
      kind: "found",
      stats: { firstDay: DAY, checkRuns: 0, fixPreviews: 1 },
    });
  });

  it.each([
    "checkRuns",
    "pagesChecked",
    "pagesWithoutFlags",
    "fixPreviews",
    "fixesSaved",
    "pairsAccepted",
    "pairsRejected",
  ])("reads a negative %s as damaged", async (name) => {
    const dir = temp.make();
    plant(dir, changed({ [name]: -1 }));
    expect(await read(dir)).toEqual({ kind: "damaged" });
  });

  it.each(["strong", "hint", "fixed", "dismissed"])(
    "reads a negative %s count of one check as damaged",
    async (name) => {
      const dir = temp.make();
      const checks = { "term.sign-in": { ...COUNTS, [name]: -1 } };
      plant(dir, changed({ checks }));
      expect(await read(dir)).toEqual({ kind: "damaged" });
    },
  );

  it.each(["elapsedMs", "docs"])(
    "reads a negative %s of the last index as damaged",
    async (name) => {
      const dir = temp.make();
      plant(dir, changed({ lastIndex: { ...STORED.lastIndex, [name]: -1 } }));
      expect(await read(dir)).toEqual({ kind: "damaged" });
    },
  );

  it.each([
    ["29 February in a leap year", changed({ firstDay: "2024-02-29" })],
    [
      "5,000 names",
      changed({
        checks: Object.fromEntries(Object.entries(manyNames).slice(1)),
      }),
    ],
  ])("reads %s as found", async (_name, text) => {
    const dir = temp.make();
    plant(dir, text);
    expect((await read(dir)).kind).toBe("found");
  });

  it("reads a file over the size limit as damaged", async () => {
    const dir = temp.make();
    // Valid JSON padded with spaces, so only the size is wrong.
    plant(dir, GOOD + " ".repeat(1024 * 1024));
    expect(await read(dir)).toEqual({ kind: "damaged" });
    truncateSync(statsFile(dir), GOOD.length);
    expect((await read(dir)).kind).toBe("found");
  });

  it("accepts every check name that ships with Tulis", async () => {
    const names = [...knownCheckNames(await loadSeedGroups())];
    expect(names.length).toBeGreaterThan(0);
    expect(names.filter((name) => !isCheckId(name))).toEqual([]);
  });
});

describe("the stats file in a repo", () => {
  async function newRepo(): Promise<TestRepo> {
    const repo = await createTestRepo();
    repos.push(repo);
    await repo.commit({ message: "first", files: { "doc.md": "text" } });
    return repo;
  }

  it("survives a cache rebuild", async () => {
    const repo = await newRepo();
    const git = await findGit();
    const location = await findCacheLocation(createGitRunner(git, repo.dir));
    await openCache(location, createCacheKey([]));
    await record(location.gitCommonDir, { kind: "fix-preview" });

    const rebuilt = await openCache(location, createCacheKey([SHIPPED]));
    expect(rebuilt.rebuilt).toBe(true);
    expect(await readStats(location)).toMatchObject({
      stats: { fixPreviews: 1 },
    });
  });

  it("is one file for two worktrees", async () => {
    const repo = await newRepo();
    const git = await findGit();
    const worktree = join(temp.make(), "wt");
    await repo.git(["worktree", "add", "-q", "-b", "other", worktree]);
    const main = await findCacheLocation(createGitRunner(git, repo.dir));
    const linked = await findCacheLocation(createGitRunner(git, worktree));

    await record(main.gitCommonDir, { kind: "fix-preview" });
    await record(linked.gitCommonDir, { kind: "fix-preview" });
    expect(await readStats(main)).toMatchObject({
      stats: { fixPreviews: 2 },
    });
  });
});
