// The edges of what the worker says about a folder it can't check.
import { realpathSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { createTestRepo, type TestRepo } from "@tulis/testkit";
import { afterEach, describe, expect, it } from "vitest";
import { allTurnsDone, makeTurns } from "../test-support/turns.js";
import { createFolderIndexer } from "./folder-indexer.js";
import { isBranch, isTeamPath } from "./message-parts.js";
import type { IndexOutcome } from "./messages.js";
import { createPageChecker } from "./page-checker.js";

const isWindows = process.platform === "win32";
const repos: TestRepo[] = [];

afterEach(async () => {
  await allTurnsDone();
  for (const repo of repos.splice(0)) repo.cleanup();
});

async function newRepo(): Promise<TestRepo> {
  const repo = await createTestRepo({ branch: "main" });
  repos.push(repo);
  await repo.commit({ message: "docs", files: { "docs/a.md": "# A page\n" } });
  return repo;
}

function learn(folder: string): Promise<IndexOutcome> {
  return createFolderIndexer({ gitPath: undefined }).index(folder);
}

describe("a folder that can't be checked", { timeout: 30_000 }, () => {
  it("is gone when a file is where its parent was", async () => {
    const repo = await newRepo();
    expect(await learn(join(repo.dir, "docs", "a.md", "inner"))).toMatchObject({
      problem: "folder-gone",
    });
  });

  // A link to itself needs admin rights on Windows.
  it.skipIf(isWindows)("is not said to be gone for another error", async () => {
    const repo = await newRepo();
    const loop = join(repo.dir, "loop");
    symlinkSync(loop, loop);
    expect(await learn(loop)).toMatchObject({ problem: "other" });
  });

  it("names the first of two errors in a team file", async () => {
    const repo = await newRepo();
    repo.writeFile(
      ".tulis/config.yaml",
      "version: 1\nthreshold: high\nminDocs: many\n",
    );
    expect(await learn(repo.dir)).toMatchObject({
      problem: "team-file",
      line: 2,
    });
  });
});

describe("isBranch", () => {
  it("refuses the last control character", () => {
    expect(isBranch(`a${String.fromCodePoint(0x1f)}`)).toBe(false);
  });
});

describe("isTeamPath", () => {
  const file = ".tulis/config.yaml";

  it("refuses a path no file can have, and accepts a plain one", () => {
    const nul = String.fromCodePoint(0);
    expect(isTeamPath(`/repo/${file}`, file)).toBe(true);
    expect(isTeamPath(`/re${nul}po/${file}`, file)).toBe(false);
    expect(isTeamPath(`/${"a".repeat(100_000)}/${file}`, file)).toBe(false);
  });
});

describe("a page the settings leave out", { timeout: 30_000 }, () => {
  it("comes with the place of the settings file", async () => {
    const repo = await newRepo();
    repo.writeFile(
      ".tulis/config.yaml",
      'version: 1\nexclude:\n  - "docs/**"\n',
    );
    const checker = createPageChecker({ gitPath: undefined }, makeTurns());
    const outcome = await checker.check({
      folder: repo.dir,
      file: join(repo.dir, "docs", "a.md"),
      text: "# A page\n",
      count: false,
      whole: false,
    });
    const root = realpathSync.native(repo.dir);
    expect(outcome).toEqual({
      kind: "not-checked",
      reason: {
        kind: "not-in-docs-set",
        settings: join(root, ".tulis", "config.yaml"),
      },
    });
  });
});
