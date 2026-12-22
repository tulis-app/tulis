import {
  readFileSync,
  readdirSync,
  mkdirSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { CacheError } from "../cache/cache-error.js";
import { problemOf } from "../test-support/problem-of.js";
import { createTempFolders } from "../test-support/temp-folders.js";
import { readStats, recordStats, STATS_PATH } from "./stats-file.js";

const isWindows = process.platform === "win32";
const temp = createTempFolders("tulis-stats-sec-");
const GOOD = JSON.stringify({
  version: 1,
  firstDay: "2026-03-10",
  lastDay: "2026-03-10",
  daysUsed: 1,
  checkRuns: 0,
  pagesChecked: 0,
  pagesWithoutFlags: 0,
  fixPreviews: 0,
  fixesSaved: 0,
  pairsAccepted: 0,
  pairsRejected: 0,
  lastIndex: null,
  checks: {},
  teamGroups: { strong: 0, hint: 0, fixed: 0, dismissed: 0 },
});

afterEach(() => {
  temp.removeAll();
});

async function expectRefused(dir: string): Promise<void> {
  const location = { gitCommonDir: dir };
  expect(await problemOf(() => readStats(location), CacheError)).toBe(
    "not-a-real-folder",
  );
  expect(
    await problemOf(
      () =>
        recordStats({
          location,
          seeds: [],
          day: "2026-03-10",
          event: { kind: "fix-preview" },
        }),
      CacheError,
    ),
  ).toBe("not-a-real-folder");
}

describe("stats.json links", () => {
  it.skipIf(isWindows)(
    "does not follow a stats.json that is a link",
    async () => {
      const dir = temp.make();
      const outside = temp.make();
      const secret = join(outside, "secret.json");
      writeFileSync(secret, GOOD);
      mkdirSync(join(dir, "tulis"));
      symlinkSync(secret, join(dir, ...STATS_PATH));

      // Control: a plain write through the link lands outside.
      writeFileSync(join(dir, ...STATS_PATH), "CHANGED");
      expect(readFileSync(secret, "utf8")).toBe("CHANGED");
      writeFileSync(secret, GOOD);

      await expectRefused(dir);
      expect(readFileSync(secret, "utf8")).toBe(GOOD);
      expect(readdirSync(outside)).toEqual(["secret.json"]);
    },
  );

  it("does not follow a tulis folder that is a link", async () => {
    const dir = temp.make();
    const outside = temp.make();
    writeFileSync(join(outside, "stats.json"), GOOD);
    symlinkSync(outside, join(dir, "tulis"), "junction");

    // Control: a plain write through the link lands outside.
    writeFileSync(join(dir, "tulis", "planted"), "x");
    expect(readdirSync(outside).sort()).toEqual(["planted", "stats.json"]);

    await expectRefused(dir);
    expect(readFileSync(join(outside, "stats.json"), "utf8")).toBe(GOOD);
    expect(readdirSync(outside).sort()).toEqual(["planted", "stats.json"]);
  });
});

describe("stats.json size", () => {
  it("does not parse a file over 1 MiB", async () => {
    const dir = temp.make();
    mkdirSync(join(dir, "tulis"));
    const file = join(dir, ...STATS_PATH);
    const location = { gitCommonDir: dir };

    // Control: the same JSON at exactly the limit is read.
    writeFileSync(file, GOOD.padEnd(1024 * 1024, " "));
    expect((await readStats(location)).kind).toBe("found");

    writeFileSync(file, GOOD.padEnd(1024 * 1024 + 1, " "));
    expect(await readStats(location)).toEqual({ kind: "damaged" });
  });
});
