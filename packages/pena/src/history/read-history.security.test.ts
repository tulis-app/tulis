import {
  readFileSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { createTestRepo, type TestRepo } from "@tulis/testkit";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { CacheError } from "../cache/cache-error.js";
import { createCacheKey } from "../cache/cache-key.js";
import { findCacheLocation } from "../cache/cache-location.js";
import { readHistoryState, writeHistoryState } from "../cache/history-state.js";
import { openCache, type OpenCache } from "../cache/open-cache.js";
import { findGit, type GitExecutable } from "../git/find-git.js";
import {
  GitCommandError,
  createGitRunner,
  type GitExit,
  type GitProcess,
  type GitRunner,
} from "../git/git-runner.js";
import { problemOf } from "../test-support/problem-of.js";
import { createTempFolders } from "../test-support/temp-folders.js";
import { readHistory, saveHistoryProgress } from "./read-history.js";

const T = 30_000;
const isWindows = process.platform === "win32";
const temp = createTempFolders("tulis-rh-");
const key = createCacheKey([]);
const A = "aa".repeat(20);
const isMarkdown = (path: string): boolean => path.endsWith(".md");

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

/** A runner for tests that must fail before git is used. */
function neverRuns(git: GitExecutable): GitRunner {
  return {
    git,
    repoDir: process.cwd(),
    run: () => Promise.reject(new Error("git must not run")),
    start: () => {
      throw new Error("git must not start");
    },
  };
}

describe("the resume point file", () => {
  let git: GitExecutable;

  beforeAll(async () => {
    git = await findGit();
  });

  it.skipIf(isWindows)(
    "refuses a history.json that is a link, and does not follow it",
    async () => {
      const { cache, dir } = await newCache();
      const outside = temp.make();
      const secret = join(outside, "secret.json");
      writeFileSync(secret, `{"lastCommit":"${A}"}`);
      symlinkSync(secret, join(cacheFolder(dir), "history.json"));

      // Control: a plain write through the link lands outside.
      writeFileSync(join(cacheFolder(dir), "history.json"), "CHANGED");
      expect(readFileSync(secret, "utf8")).toBe("CHANGED");
      writeFileSync(secret, `{"lastCommit":"${A}"}`);

      expect(await problemOf(() => readHistoryState(cache), CacheError)).toBe(
        "not-a-real-folder",
      );
      expect(
        await problemOf(
          () => writeHistoryState(cache, { lastCommit: "bb".repeat(20) }),
          CacheError,
        ),
      ).toBe("not-a-real-folder");
      expect(
        await problemOf(
          () =>
            readHistory({
              runner: neverRuns(git),
              cache,
              prodCommit: "cc".repeat(20),
              isDoc: isMarkdown,
              maxCommits: 5,
            }),
          CacheError,
        ),
      ).toBe("not-a-real-folder");
      expect(readFileSync(secret, "utf8")).toBe(`{"lastCommit":"${A}"}`);
    },
  );

  it("refuses a tulis/cache folder that is a link, and does not follow it", async () => {
    const { cache, dir } = await newCache();
    const outside = temp.make();
    writeFileSync(join(outside, "history.json"), `{"lastCommit":"${A}"}`);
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
      await problemOf(
        () => writeHistoryState(cache, { lastCommit: "bb".repeat(20) }),
        CacheError,
      ),
    ).toBe("not-a-real-folder");
    expect(readdirSync(outside)).toEqual(["history.json"]);
    expect(readFileSync(join(outside, "history.json"), "utf8")).toBe(
      `{"lastCommit":"${A}"}`,
    );
  });

  const invalid: readonly (readonly [string, string])[] = [
    ["an extra key", JSON.stringify({ lastCommit: A, other: true })],
    ["a non-hex ID", JSON.stringify({ lastCommit: "z".repeat(40) })],
    ["an upper-case ID", JSON.stringify({ lastCommit: A.toUpperCase() })],
    ["a file over 4 KiB", `{"lastCommit":"${A}"}${" ".repeat(5000)}`],
  ];

  it.each(invalid)("reads %s as no resume point", async (_name, content) => {
    const { cache, dir } = await newCache();
    writeFileSync(join(cacheFolder(dir), "history.json"), content);
    expect(await readHistoryState(cache)).toEqual({ lastCommit: undefined });
  });

  it("rejects bad options before git starts or the cache is read", async () => {
    const { cache } = await newCache();
    const good = {
      runner: neverRuns(git),
      cache,
      prodCommit: A,
      isDoc: isMarkdown,
      maxCommits: 5,
    };
    const bad: [string, object, RegExp][] = [
      ["a short ID", { prodCommit: "abc1234" }, /Not a full object ID/],
      ["a flag", { prodCommit: "--all" }, /Not a full object ID/],
      ["no commits", { maxCommits: 0 }, /integer of 1 or more/],
      ["half a commit", { maxCommits: 1.5 }, /integer of 1 or more/],
      ["a negative size", { maxBlobBytes: -1 }, /integer of 0 or more/],
      ["no time", { listTimeoutMs: 0 }, /integer of 1 or more/],
    ];
    for (const [name, change, message] of bad) {
      await expect(readHistory({ ...good, ...change }), name).rejects.toThrow(
        message,
      );
    }
  });
});

describe("readHistory checks its options first", () => {
  it("rejects a bad option before the cache is read", async () => {
    const git = await findGit();
    const { cache, dir } = await newCache();
    // Control: with a good option, the link on the way to the cache is found.
    const outside = temp.make();
    rmSync(cacheFolder(dir), { recursive: true });
    symlinkSync(outside, cacheFolder(dir), "junction");
    const options = {
      runner: neverRuns(git),
      cache,
      prodCommit: A,
      isDoc: isMarkdown,
      maxCommits: 5,
    };
    expect(await problemOf(() => readHistory(options), CacheError)).toBe(
      "not-a-real-folder",
    );
    await expect(readHistory({ ...options, maxCommits: 0 })).rejects.toThrow(
      /integer of 1 or more/,
    );
    await expect(
      readHistory({ ...options, prodCommit: "--all" }),
    ).rejects.toThrow(/Not a full object ID/);
  });
});

describe("readHistory with a doc named like a flag", () => {
  let git: GitExecutable;
  let repo: TestRepo | undefined;

  beforeAll(async () => {
    git = await findGit();
  });

  afterEach(() => {
    repo?.cleanup();
  });

  it(
    "reads the doc as itself",
    async () => {
      repo = await createTestRepo({ branch: "main" });
      await repo.commit({
        message: "one",
        files: { "--output=x.md": "Click Login to start.\n" },
      });
      await repo.commit({
        message: "two",
        files: { "--output=x.md": "Click Log in to start.\n" },
      });
      const runner = createGitRunner(git, repo.dir);
      const cache = await openCache(await findCacheLocation(runner), key);
      const result = await readHistory({
        runner,
        cache,
        prodCommit: (await repo.git(["rev-parse", "HEAD"])).trim(),
        isDoc: isMarkdown,
        maxCommits: 10,
      });
      expect(result.commits[0]?.edits).toEqual([
        {
          path: "--output=x.md",
          changes: [
            {
              before: "Login",
              after: "Log in",
              line: 1,
              inCode: false,
              nextToPrevious: false,
            },
          ],
          dropped: 0,
        },
      ]);
    },
    T,
  );
});

const OLD = "1".repeat(40);
const NEW = "2".repeat(40);

interface Fake {
  readonly runner: GitRunner;
  /** The git commands started, in order. */
  readonly starts: string[];
  /** True once the blob reader ended git's input, which is how it closes. */
  readonly blobInputEnded: () => boolean;
}

/**
 * A stand-in runner. `git log` gives one commit that edited two docs (or
 * exits with an error). `git cat-file` exits at once when asked to read, or
 * stays silent, depending on `catFile`.
 */
function makeFake(
  git: GitExecutable,
  options: {
    logExit?: number;
    docs?: number;
    catFile: "exits-on-read" | "silent";
  },
): Fake {
  const starts: string[] = [];
  let blobInput: PassThrough | undefined;

  const logProcess = (): GitProcess => {
    const stdout = new PassThrough();
    const exitCode = options.logExit ?? 0;
    const names = Array.from(
      { length: options.docs ?? 2 },
      (_, i) => `doc-${String(i)}.md`,
    );
    const output =
      `${A} 5\0\n` +
      names.map((name) => `:100644 100644 ${OLD} ${NEW} M\0${name}\0`).join("");
    if (exitCode === 0) {
      stdout.end(Buffer.from(output));
    } else {
      stdout.end();
    }
    const exited = new Promise<GitExit>((resolve) => {
      stdout.once("end", () => {
        resolve({ exitCode, signal: null, stderr: "" });
      });
      stdout.resume();
    });
    return { stdin: new PassThrough(), stdout, exited, stop: () => undefined };
  };

  const catFileProcess = (): GitProcess => {
    const stdin = new PassThrough();
    blobInput = stdin;
    const stdout = new PassThrough();
    let finish: (exit: GitExit) => void = () => undefined;
    const exited = new Promise<GitExit>((resolve) => {
      finish = resolve;
    });
    stdin.on("end", () => {
      finish({ exitCode: 0, signal: null, stderr: "" });
    });
    stdin.on("data", () => {
      if (options.catFile === "exits-on-read") {
        finish({ exitCode: 128, signal: null, stderr: "" });
      }
    });
    stdin.resume();
    return {
      stdin,
      stdout,
      exited,
      stop() {
        finish({ exitCode: null, signal: "SIGKILL", stderr: "" });
      },
    };
  };

  const runner: GitRunner = {
    git,
    repoDir: process.cwd(),
    run: () => Promise.reject(new Error("unexpected run")),
    start: (command) => {
      starts.push(command);
      return command === "log" ? logProcess() : catFileProcess();
    },
  };
  return {
    runner,
    starts,
    blobInputEnded: () => blobInput?.writableEnded === true,
  };
}

describe("readHistory closes the blob reader", () => {
  let git: GitExecutable;

  beforeAll(async () => {
    git = await findGit();
  });

  it("closes it when a read rejects, and rejects with that error", async () => {
    const { cache } = await newCache();
    const fake = makeFake(git, { catFile: "exits-on-read" });
    const error: unknown = await readHistory({
      runner: fake.runner,
      cache,
      prodCommit: A,
      isDoc: isMarkdown,
      maxCommits: 5,
    }).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(GitCommandError);
    // One reader for both docs, and git's input was ended.
    expect(fake.starts).toEqual(["log", "cat-file"]);
    expect(fake.blobInputEnded()).toBe(true);
  });

  it("reads nothing from a commit with too many docs", async () => {
    const { cache } = await newCache();
    const fake = makeFake(git, { docs: 1001, catFile: "exits-on-read" });
    const result = await readHistory({
      runner: fake.runner,
      cache,
      prodCommit: A,
      isDoc: isMarkdown,
      maxCommits: 5,
    });
    expect(result.commits).toHaveLength(1);
    expect(result.commits[0]).toMatchObject({ edits: [], skipped: [] });
    expect(result.commits[0]?.commit.docsOverLimit).toBe(true);
    expect(fake.starts).toEqual(["log"]);
  });

  it("starts no blob reader when the listing rejects", async () => {
    const { cache } = await newCache();
    const fake = makeFake(git, { logExit: 128, catFile: "silent" });
    const error: unknown = await readHistory({
      runner: fake.runner,
      cache,
      prodCommit: A,
      isDoc: isMarkdown,
      maxCommits: 5,
    }).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(GitCommandError);
    expect(fake.starts).toEqual(["log"]);
  });

  it("writes no resume point when the read fails", async () => {
    const { cache } = await newCache();
    const fake = makeFake(git, { catFile: "exits-on-read" });
    await readHistory({
      runner: fake.runner,
      cache,
      prodCommit: A,
      isDoc: isMarkdown,
      maxCommits: 5,
    }).catch(() => undefined);
    expect(await readHistoryState(cache)).toEqual({ lastCommit: undefined });
  });

  it("saves the commit the read went up to, only when asked", async () => {
    const { cache } = await newCache();
    await saveHistoryProgress(cache, {
      commits: [],
      startedAfter: undefined,
      restarted: false,
      reachedLimit: false,
      readUpTo: A,
    });
    expect(await readHistoryState(cache)).toEqual({ lastCommit: A });
  });
});
