import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { createTestRepo, type TestRepo } from "@tulis/testkit";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { findGit, type GitExecutable } from "../git/find-git.js";
import { createGitRunner } from "../git/git-runner.js";
import { CacheError } from "./cache-error.js";
import { createCacheKey } from "./cache-key.js";
import { findCacheLocation } from "./cache-location.js";
import { openCache } from "./open-cache.js";
import { createTempFolders } from "../test-support/temp-folders.js";
import { problemOf } from "../test-support/problem-of.js";

const isWindows = process.platform === "win32";
const key = createCacheKey([]);
const temp = createTempFolders("tulis-cs-");
const repos: TestRepo[] = [];
let git: GitExecutable;

beforeAll(async () => {
  git = await findGit();
});

afterEach(() => {
  for (const repo of repos.splice(0)) repo.cleanup();
  temp.removeAll();
});

describe("cache folder links", () => {
  it("refuses tulis as a link to an outside folder", async () => {
    const gitDir = temp.make();
    const outside = temp.make();
    writeFileSync(join(outside, "stats.json"), "OUTSIDE");
    symlinkSync(outside, join(gitDir, "tulis"), "junction");

    // Control: a plain mkdir and write through the link land outside.
    mkdirSync(join(gitDir, "tulis", "cache"));
    expect(existsSync(join(outside, "cache"))).toBe(true);
    rmSync(join(outside, "cache"), { recursive: true });

    expect(
      await problemOf(
        () => openCache({ gitCommonDir: gitDir }, key),
        CacheError,
      ),
    ).toBe("not-a-real-folder");
    expect(readdirSync(outside)).toEqual(["stats.json"]);
    expect(readFileSync(join(outside, "stats.json"), "utf8")).toBe("OUTSIDE");
  });

  it("refuses tulis/cache as a link to an outside folder", async () => {
    const gitDir = temp.make();
    const outside = temp.make();
    writeFileSync(join(outside, "key.json"), "OUTSIDE");
    writeFileSync(join(outside, "entry.bin"), "KEEP");
    mkdirSync(join(gitDir, "tulis"));
    symlinkSync(outside, join(gitDir, "tulis", "cache"), "junction");

    // Control: a plain write through the link lands outside.
    writeFileSync(join(gitDir, "tulis", "cache", "planted"), "x");
    expect(existsSync(join(outside, "planted"))).toBe(true);
    rmSync(join(outside, "planted"));

    expect(
      await problemOf(
        () => openCache({ gitCommonDir: gitDir }, key),
        CacheError,
      ),
    ).toBe("not-a-real-folder");
    expect(readdirSync(outside).sort()).toEqual(["entry.bin", "key.json"]);
    expect(readFileSync(join(outside, "key.json"), "utf8")).toBe("OUTSIDE");
    expect(readFileSync(join(outside, "entry.bin"), "utf8")).toBe("KEEP");
  });

  it.skipIf(isWindows)(
    "refuses key.json as a file link to an outside file",
    async () => {
      const gitDir = temp.make();
      const outside = temp.make();
      const secret = join(outside, "secret.json");
      writeFileSync(secret, "ORIGINAL");
      mkdirSync(join(gitDir, "tulis", "cache"), { recursive: true });
      const link = join(gitDir, "tulis", "cache", "key.json");
      symlinkSync(secret, link);
      writeFileSync(join(gitDir, "tulis", "cache", "planted"), "x");

      // Control: a plain write follows the link.
      writeFileSync(link, "CHANGED");
      expect(readFileSync(secret, "utf8")).toBe("CHANGED");
      writeFileSync(secret, "ORIGINAL");

      expect(
        await problemOf(
          () => openCache({ gitCommonDir: gitDir }, key),
          CacheError,
        ),
      ).toBe("not-a-real-folder");
      expect(readFileSync(secret, "utf8")).toBe("ORIGINAL");
      // Nothing was deleted either.
      expect(existsSync(join(gitDir, "tulis", "cache", "planted"))).toBe(true);
    },
  );
});

describe("GIT_DIR and GIT_COMMON_DIR in the environment", () => {
  it("do not redirect the cache location", async () => {
    const repo = await createTestRepo();
    const other = await createTestRepo();
    repos.push(repo, other);
    await repo.commit({ message: "a", files: { "a.md": "a" } });
    await other.commit({ message: "b", files: { "b.md": "b" } });
    const otherGit = join(other.dir, ".git");

    // Control: plain git follows GIT_COMMON_DIR from the environment.
    const plain = execFileSync(git.path, ["rev-parse", "--git-common-dir"], {
      cwd: repo.dir,
      encoding: "utf8",
      env: { ...process.env, GIT_DIR: otherGit, GIT_COMMON_DIR: otherGit },
    });
    expect(realpathSync.native(plain.trim())).toBe(
      realpathSync.native(otherGit),
    );

    // Guard: the runner already drops GIT_* variables; this keeps it so.
    const runner = createGitRunner(git, repo.dir, {
      ...process.env,
      GIT_DIR: otherGit,
      GIT_COMMON_DIR: otherGit,
    });
    const location = await findCacheLocation(runner);
    expect(location.gitCommonDir).toBe(
      realpathSync.native(join(repo.dir, ".git")),
    );
  });
});
