import { PassThrough } from "node:stream";
import { cloneTestRepo, createTestRepo, type TestRepo } from "@tulis/testkit";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { findGit, type GitExecutable } from "./find-git.js";
import {
  createGitRunner,
  GitCommandError,
  type GitExit,
  type GitRunner,
} from "./git-runner.js";
import {
  DEFAULT_LAST_CHANGED_MAX_COMMITS,
  DEFAULT_LAST_CHANGED_TIME_LIMIT_MS,
  readLastChangedDates,
} from "./last-changed.js";

const T = 30_000;

/** A fixed commit time: day `n` of 2026 (n = 0 is 1 January), in Unix seconds. */
function at(day: number): number {
  return Date.UTC(2026, 0, 1 + day) / 1000;
}

function when(day: number): Date {
  return new Date(at(day) * 1000);
}

const ID1 = "a".repeat(40);
const ID2 = "b".repeat(40);
const ID64 = "c".repeat(64);
const COMMIT = "d".repeat(40);

function meta(status: string, id: string = ID1, id2: string = ID2): string {
  return `\n:100644 100644 ${id} ${id2} ${status}`;
}

/** Wraps a runner and counts how many times `git log` was started. */
function watchStarts(real: GitRunner): {
  runner: GitRunner;
  started: () => number;
} {
  let count = 0;
  const runner: GitRunner = {
    ...real,
    start: (command, args, options) => {
      count += 1;
      return real.start(command, args, options);
    },
  };
  return { runner, started: () => count };
}

describe("readLastChangedDates with real git", () => {
  let git: GitExecutable;
  let repos: TestRepo[] = [];

  beforeAll(async () => {
    git = await findGit();
  });

  afterEach(() => {
    for (const repo of repos) {
      repo.cleanup();
    }
    repos = [];
  });

  async function newRepo(): Promise<TestRepo> {
    const repo = await createTestRepo();
    repos.push(repo);
    return repo;
  }

  async function head(repo: TestRepo): Promise<string> {
    return (await repo.git(["rev-parse", "HEAD"])).trim();
  }

  async function read(
    repo: TestRepo,
    wanted: readonly string[],
    options?: { timeLimitMs?: number; maxCommits?: number },
  ) {
    return await readLastChangedDates(
      createGitRunner(git, repo.dir),
      await head(repo),
      new Set(wanted),
      { timeLimitMs: 20_000, ...options },
    );
  }

  it("exports the documented defaults", () => {
    expect(DEFAULT_LAST_CHANGED_TIME_LIMIT_MS).toBe(200);
    expect(DEFAULT_LAST_CHANGED_MAX_COMMITS).toBe(50_000);
  });

  it(
    "dates each doc by its newest change, keeps creation time for untouched docs and ignores unwanted paths",
    async () => {
      const repo = await newRepo();
      await repo.commit({
        message: "one",
        files: { "a.md": "a1\n", "b.md": "b1\n", "other.txt": "x\n" },
        date: when(0),
      });
      await repo.commit({
        message: "two",
        files: { "a.md": "a2\n" },
        date: when(1),
      });
      await repo.commit({
        message: "three",
        files: { "a.md": "a3\n", "other.txt": "y\n" },
        date: when(2),
      });
      const result = await read(repo, ["a.md", "b.md"]);
      expect(result.status).toBe("complete");
      expect([...result.dates]).toEqual(
        expect.arrayContaining([
          ["a.md", at(2)],
          ["b.md", at(0)],
        ]),
      );
      expect(result.dates.size).toBe(2);
    },
    T,
  );

  it(
    "gives a deleted then re-added doc the re-add time, and a deleted doc its delete time",
    async () => {
      const repo = await newRepo();
      await repo.commit({
        message: "add",
        files: { "a.md": "a\n", "gone.md": "g\n" },
        date: when(0),
      });
      await repo.commit({
        message: "delete",
        remove: ["a.md", "gone.md"],
        date: when(1),
      });
      await repo.commit({
        message: "re-add",
        files: { "a.md": "a again\n" },
        date: when(2),
      });
      const result = await read(repo, ["a.md", "gone.md"]);
      expect(result.dates.get("a.md")).toBe(at(2));
      expect(result.dates.get("gone.md")).toBe(at(1));
      expect(result.status).toBe("complete");
    },
    T,
  );

  it(
    "uses the merge commit time for a doc changed on a feature branch (first parent only)",
    async () => {
      const repo = await newRepo();
      await repo.commit({
        message: "base",
        files: { "a.md": "a\n", "f.md": "f\n" },
        date: when(0),
      });
      await repo.createBranch("feature");
      await repo.checkout("feature");
      await repo.commit({
        message: "feature work",
        files: { "f.md": "f2\n", "new.md": "n\n" },
        date: when(1),
      });
      await repo.checkout("main");
      await repo.commit({
        message: "main work",
        files: { "a.md": "a2\n" },
        date: when(2),
      });
      await repo.git(["merge", "--no-ff", "--no-commit", "feature"]);
      await repo.commit({ message: "merge", date: when(5) });
      const result = await read(repo, ["a.md", "f.md", "new.md"]);
      expect(result.dates.get("f.md")).toBe(at(5));
      expect(result.dates.get("new.md")).toBe(at(5));
      expect(result.dates.get("a.md")).toBe(at(2));
      expect(result.status).toBe("complete");
    },
    T,
  );

  it(
    "is not shifted by empty commits in the middle",
    async () => {
      const repo = await newRepo();
      await repo.commit({
        message: "one",
        files: { "a.md": "a\n", "b.md": "b\n" },
        date: when(0),
      });
      await repo.commit({ message: "empty 1", date: when(1) });
      await repo.commit({
        message: "two",
        files: { "b.md": "b2\n" },
        date: when(2),
      });
      await repo.commit({ message: "empty 2", date: when(3) });
      await repo.commit({ message: "empty 3", date: when(4) });
      const result = await read(repo, ["a.md", "b.md"]);
      expect(result.dates.get("a.md")).toBe(at(0));
      expect(result.dates.get("b.md")).toBe(at(2));
      expect(result.status).toBe("complete");
    },
    T,
  );

  it(
    "is complete when history runs out with a wanted path never seen",
    async () => {
      const repo = await newRepo();
      await repo.commit({
        message: "zero",
        files: { "other.txt": "o\n" },
        date: when(-1),
      });
      await repo.commit({
        message: "one",
        files: { "a.md": "a\n" },
        date: when(0),
      });
      const result = await read(repo, ["a.md", "never.md"]);
      expect(result.status).toBe("complete");
      expect([...result.dates]).toEqual([["a.md", at(0)]]);
    },
    T,
  );

  it(
    "skips the history for a one-commit repo",
    async () => {
      const repo = await newRepo();
      await repo.commit({
        message: "one",
        files: { "a.md": "a\n" },
        date: when(0),
      });
      const { runner, started } = watchStarts(createGitRunner(git, repo.dir));
      const result = await readLastChangedDates(
        runner,
        await head(repo),
        new Set(["a.md"]),
        { timeLimitMs: 20_000 },
      );
      expect(result.status).toBe("complete");
      expect(result.dates.size).toBe(0);
      expect(started()).toBe(0);
    },
    T,
  );

  it(
    "skips the history for a depth-1 clone of a three-commit repo",
    async () => {
      const source = await newRepo();
      for (const day of [0, 1, 2]) {
        await source.commit({
          message: `c${String(day)}`,
          files: { "a.md": `a${String(day)}\n` },
          date: when(day),
        });
      }
      const clone = await cloneTestRepo(source, { depth: 1 });
      repos.push(clone);
      const { runner, started } = watchStarts(createGitRunner(git, clone.dir));
      const result = await readLastChangedDates(
        runner,
        await head(clone),
        new Set(["a.md"]),
        { timeLimitMs: 20_000 },
      );
      expect(result.status).toBe("complete");
      expect(result.dates.size).toBe(0);
      expect(started()).toBe(0);
    },
    T,
  );

  it(
    "still reads the history for a two-commit repo and a full clone",
    async () => {
      const source = await newRepo();
      await source.commit({
        message: "one",
        files: { "a.md": "a\n" },
        date: when(0),
      });
      await source.commit({
        message: "two",
        files: { "a.md": "a2\n" },
        date: when(1),
      });
      const clone = await cloneTestRepo(source);
      repos.push(clone);
      for (const repo of [source, clone]) {
        const { runner, started } = watchStarts(createGitRunner(git, repo.dir));
        const result = await readLastChangedDates(
          runner,
          await head(repo),
          new Set(["a.md"]),
          { timeLimitMs: 20_000 },
        );
        expect(result.dates.get("a.md")).toBe(at(1));
        expect(started()).toBe(1);
      }
    },
    T,
  );

  it(
    "gives the parent check no more time than the read's own limit",
    async () => {
      const repo = await newRepo();
      await repo.commit({
        message: "one",
        files: { "a.md": "a\n" },
        date: when(0),
      });
      const real = createGitRunner(git, repo.dir);
      const limits: (number | undefined)[] = [];
      const runner: GitRunner = {
        ...real,
        run: (command, args, options) => {
          limits.push(options?.timeoutMs);
          return real.run(command, args, options);
        },
      };
      await readLastChangedDates(runner, await head(repo), new Set(["a.md"]), {
        timeLimitMs: 20_000,
      });
      expect(limits).toEqual([20_000]);
    },
    T,
  );

  it(
    "falls through to the normal read when the parent check fails",
    async () => {
      const repo = await newRepo();
      await repo.commit({
        message: "one",
        files: { "a.md": "a\n" },
        date: when(0),
      });
      const real = createGitRunner(git, repo.dir);
      const runner: GitRunner = {
        ...real,
        run: () => Promise.reject(new Error("no git today")),
      };
      const result = await readLastChangedDates(
        runner,
        await head(repo),
        new Set(["a.md"]),
        { timeLimitMs: 20_000 },
      );
      expect(result.dates.get("a.md")).toBe(at(0));
    },
    T,
  );

  it(
    "limits the walk with maxCommits",
    async () => {
      const repo = await newRepo();
      await repo.commit({
        message: "one",
        files: { "a.md": "a\n" },
        date: when(0),
      });
      await repo.commit({
        message: "two",
        files: { "b.md": "b\n" },
        date: when(1),
      });
      const limited = await read(repo, ["a.md", "b.md"], { maxCommits: 1 });
      expect(limited.status).toBe("limited");
      expect([...limited.dates]).toEqual([["b.md", at(1)]]);

      const enough = await read(repo, ["b.md"], { maxCommits: 1 });
      expect(enough.status).toBe("complete");
      expect(enough.dates.get("b.md")).toBe(at(1));

      const wide = await read(repo, ["a.md", "b.md"], { maxCommits: 2 });
      expect(wide.status).toBe("complete");
      expect(wide.dates.size).toBe(2);
    },
    T,
  );

  it(
    "gives unavailable for a commit that is not in the repo",
    async () => {
      const repo = await newRepo();
      await repo.commit({
        message: "one",
        files: { "a.md": "a\n" },
        date: when(0),
      });
      const result = await readLastChangedDates(
        createGitRunner(git, repo.dir),
        "e".repeat(40),
        new Set(["a.md"]),
        { timeLimitMs: 20_000 },
      );
      expect(result.status).toBe("unavailable");
      expect(result.dates.size).toBe(0);
    },
    T,
  );

  it(
    "gives an empty complete result for no paths without running git",
    async () => {
      const repo = await newRepo();
      const runner = createGitRunner(git, repo.dir);
      let started = 0;
      const counting: GitRunner = {
        ...runner,
        start: (...args) => {
          started += 1;
          return runner.start(...args);
        },
      };
      const result = await readLastChangedDates(counting, COMMIT, new Set());
      expect(result).toEqual({ dates: new Map(), status: "complete" });
      expect(started).toBe(0);
    },
    T,
  );

  it(
    "gives no dates for a depth-1 clone and the boundary commit time to untouched files in a depth-2 clone",
    async () => {
      const source = await newRepo();
      await source.commit({
        message: "one",
        files: { "a.md": "a\n", "b.md": "b\n" },
        date: when(0),
      });
      await source.commit({
        message: "two",
        files: { "b.md": "b2\n" },
        date: when(1),
      });
      await source.commit({
        message: "three",
        files: { "c.md": "c\n" },
        date: when(2),
      });

      const depth1 = await cloneTestRepo(source, { depth: 1 });
      repos.push(depth1);
      const one = await read(depth1, ["a.md", "b.md", "c.md"]);
      // The boundary commit has no parent here, so the read is skipped.
      expect(one.status).toBe("complete");
      expect(one.dates.size).toBe(0);

      const depth2 = await cloneTestRepo(source, { depth: 2 });
      repos.push(depth2);
      const two = await read(depth2, ["a.md", "b.md", "c.md"]);
      expect(two.status).toBe("complete");
      expect(two.dates.get("c.md")).toBe(at(2));
      expect(two.dates.get("b.md")).toBe(at(1));
      expect(two.dates.get("a.md")).toBe(at(1));
    },
    T,
  );
});

interface Fake {
  readonly runner: GitRunner;
  readonly stdout: PassThrough;
  readonly stopCalls: () => number;
  readonly args: () => readonly string[];
  readonly exit: (exit: Partial<GitExit>) => void;
}

function makeFake(git: GitExecutable): Fake {
  const stdout = new PassThrough();
  const stdin = new PassThrough();
  let stops = 0;
  let seen: readonly string[] = [];
  let resolveExit: (exit: GitExit) => void = () => undefined;
  const exited = new Promise<GitExit>((resolve) => {
    resolveExit = resolve;
  });
  const real = createGitRunner(git, process.cwd());
  const runner: GitRunner = {
    ...real,
    // The commit has a parent, so the history is read.
    run: () => Promise.resolve(`${"e".repeat(40)}\n`),
    start: (_command, args) => {
      seen = args;
      return {
        stdin,
        stdout,
        exited,
        stop() {
          stops += 1;
          resolveExit({ exitCode: null, signal: "SIGKILL", stderr: "" });
        },
      };
    },
  };
  return {
    runner,
    stdout,
    stopCalls: () => stops,
    args: () => seen,
    exit: (exit) => {
      resolveExit({ exitCode: 0, signal: null, stderr: "", ...exit });
    },
  };
}

/** Lets the parent check finish, so `git log` has been started. */
async function gitStarted(): Promise<void> {
  await new Promise<void>((resolve) => {
    setImmediate(resolve);
  });
}

/** Tokens as git writes them: each one ends with a NUL. */
function tokens(...parts: string[]): Buffer {
  return Buffer.from(parts.map((part) => `${part}\0`).join(""));
}

describe("readLastChangedDates with a stand-in git", () => {
  let git: GitExecutable;

  beforeAll(async () => {
    git = await findGit();
  });

  const wanted = (...paths: string[]): ReadonlySet<string> => new Set(paths);

  it("does not count the parent check toward the history read's time limit", async () => {
    const fake = makeFake(git);
    const slowParentCheck: GitRunner = {
      ...fake.runner,
      run: async () => {
        await new Promise<void>((resolve) => {
          setTimeout(resolve, 500);
        });
        return `${"e".repeat(40)}\n`;
      },
    };
    const pending = readLastChangedDates(
      slowParentCheck,
      COMMIT,
      wanted("a.md"),
      { timeLimitMs: 1000 },
    );
    // 1200 ms after the call: past the 1000 ms limit counted from the call, but
    // well inside the limit counted from the log start (about 1500 ms). The wide
    // gaps keep this steady on a slow Windows runner.
    setTimeout(() => {
      fake.stdout.write(tokens("1000", meta("M"), "a.md"));
    }, 1200);
    const result = await pending;
    expect(result.status).toBe("complete");
    expect([...result.dates]).toEqual([["a.md", 1000]]);
  });

  it("says unavailable when the output was let go", async () => {
    const fake = makeFake(git);
    const pending = readLastChangedDates(
      fake.runner,
      COMMIT,
      wanted("a.md", "b.md"),
      { timeLimitMs: 20_000 },
    );
    fake.stdout.write(tokens("1000", meta("M"), "a.md"));
    // What start() reports then: no exit code.
    fake.exit({ exitCode: null });
    expect((await pending).status).toBe("unavailable");
  });

  it("stops git as soon as every path is dated, without waiting for the rest", async () => {
    const fake = makeFake(git);
    const pending = readLastChangedDates(
      fake.runner,
      COMMIT,
      wanted("a.md", "b/x.md"),
      { timeLimitMs: 20_000 },
    );
    // The stream never ends after these tokens.
    fake.stdout.write(
      tokens("1000", meta("M"), "a.md", meta("A"), "b/x.md", "900"),
    );
    const result = await pending;
    expect(result.status).toBe("complete");
    expect([...result.dates]).toEqual([
      ["a.md", 1000],
      ["b/x.md", 1000],
    ]);
    expect(fake.stopCalls()).toBeGreaterThanOrEqual(1);
  });

  it("resolves only after git has exited, once it was stopped", async () => {
    const stdout = new PassThrough();
    const order: string[] = [];
    const real = createGitRunner(git, process.cwd());
    const runner: GitRunner = {
      ...real,
      start: () => {
        let resolveExit: (exit: GitExit) => void = () => undefined;
        const exited = new Promise<GitExit>((resolve) => {
          resolveExit = resolve;
        });
        return {
          stdin: new PassThrough(),
          stdout,
          exited,
          stop() {
            order.push("stop");
            // A stopped git takes a moment to go away (Windows).
            setTimeout(() => {
              order.push("exited");
              resolveExit({ exitCode: null, signal: "SIGKILL", stderr: "" });
            }, 50);
          },
        };
      },
    };
    const pending = readLastChangedDates(runner, COMMIT, wanted("a.md"), {
      timeLimitMs: 20_000,
    });
    stdout.write(tokens("1000", meta("M"), "a.md"));
    const result = await pending;
    order.push("resolved");
    expect(result.status).toBe("complete");
    expect(order).toEqual(["stop", "exited", "resolved"]);

    // The same for the time limit.
    order.length = 0;
    const limited = await readLastChangedDates(runner, COMMIT, wanted("a.md"), {
      timeLimitMs: 20,
    });
    order.push("resolved");
    expect(limited.status).toBe("limited");
    expect(order).toEqual(["stop", "exited", "resolved"]);
  });

  it("passes the exact log arguments", async () => {
    const fake = makeFake(git);
    const pending = readLastChangedDates(fake.runner, COMMIT, wanted("a.md"), {
      maxCommits: 7,
    });
    fake.exit({ exitCode: 0 });
    await pending;
    expect(fake.args()).toEqual([
      "--first-parent",
      "-m",
      "--no-renames",
      "--no-color",
      "--raw",
      "--no-abbrev",
      "-z",
      "--format=%ct",
      "--max-count=7",
      COMMIT,
    ]);
  });

  it("returns limited after the time limit when git prints and exits nothing", async () => {
    // Fake timers: the result must not come before the limit (49 ms) and must
    // come at the limit (50 ms), with no real clock to read.
    vi.useFakeTimers();
    try {
      const fake = makeFake(git);
      let settled = false;
      const pending = readLastChangedDates(
        fake.runner,
        COMMIT,
        wanted("a.md"),
        { timeLimitMs: 50 },
      ).then((result) => {
        settled = true;
        return result;
      });
      await vi.advanceTimersByTimeAsync(0);
      await vi.advanceTimersByTimeAsync(49);
      expect(settled).toBe(false);
      expect(fake.stopCalls()).toBe(0);
      await vi.advanceTimersByTimeAsync(1);
      expect(await pending).toEqual({ dates: new Map(), status: "limited" });
      expect(fake.stopCalls()).toBe(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("keeps the dates found so far when the time limit fires", async () => {
    const fake = makeFake(git);
    const pending = readLastChangedDates(
      fake.runner,
      COMMIT,
      wanted("a.md", "b.md"),
      { timeLimitMs: 200 },
    );
    fake.stdout.write(tokens("1000", meta("M"), "a.md"));
    const result = await pending;
    expect(result.status).toBe("limited");
    expect([...result.dates]).toEqual([["a.md", 1000]]);
  });

  it("reads tokens split one byte per chunk", async () => {
    const fake = makeFake(git);
    const pending = readLastChangedDates(
      fake.runner,
      COMMIT,
      wanted("dir/café.md", "b.md"),
      { timeLimitMs: 20_000 },
    );
    const bytes = tokens(
      "2000",
      meta("M"),
      "dir/café.md",
      "1500",
      meta("A"),
      "b.md",
    );
    for (const byte of bytes) {
      fake.stdout.write(Buffer.from([byte]));
    }
    const result = await pending;
    expect(result.status).toBe("complete");
    expect(result.dates.get("dir/café.md")).toBe(2000);
    expect(result.dates.get("b.md")).toBe(1500);
  });

  it("takes a path token verbatim, even with a leading newline", async () => {
    const fake = makeFake(git);
    const pending = readLastChangedDates(
      fake.runner,
      COMMIT,
      wanted("\nodd.md"),
      { timeLimitMs: 20_000 },
    );
    fake.stdout.write(tokens("3000", meta("A"), "\nodd.md"));
    const result = await pending;
    expect(result.dates.get("\nodd.md")).toBe(3000);
  });

  it("is complete when git exits 0 with fewer than maxCommits commits", async () => {
    const fake = makeFake(git);
    const pending = readLastChangedDates(
      fake.runner,
      COMMIT,
      wanted("a.md", "gone.md"),
      { maxCommits: 3 },
    );
    await gitStarted();
    fake.stdout.write(tokens("1000", meta("M"), "a.md", "900"));
    fake.stdout.end();
    fake.exit({ exitCode: 0 });
    const result = await pending;
    expect(result.status).toBe("complete");
    expect([...result.dates]).toEqual([["a.md", 1000]]);
  });

  it("is limited when exactly maxCommits commits were seen with paths undated", async () => {
    const fake = makeFake(git);
    const pending = readLastChangedDates(
      fake.runner,
      COMMIT,
      wanted("a.md", "b.md"),
      { maxCommits: 2 },
    );
    await gitStarted();
    fake.stdout.write(tokens("1000", meta("M"), "a.md", "900"));
    fake.exit({ exitCode: 0 });
    const result = await pending;
    expect(result.status).toBe("limited");
    expect(result.dates.size).toBe(1);
  });

  it("gives unavailable when git exits non-zero, or cannot start", async () => {
    const failed = makeFake(git);
    const first = readLastChangedDates(failed.runner, COMMIT, wanted("a.md"));
    failed.stdout.write(tokens("1000", meta("M"), "other.md"));
    failed.exit({ exitCode: 128 });
    expect(await first).toEqual({ dates: new Map(), status: "unavailable" });

    const killed = makeFake(git);
    const second = readLastChangedDates(killed.runner, COMMIT, wanted("a.md"));
    killed.exit({ exitCode: null, signal: "SIGKILL" });
    expect((await second).status).toBe("unavailable");

    const base = makeFake(git);
    const never: GitRunner = {
      ...base.runner,
      start: () => {
        throw new Error("no git");
      },
    };
    expect(
      (await readLastChangedDates(never, COMMIT, wanted("a.md"))).status,
    ).toBe("unavailable");
  });

  it("gives unavailable when git reports a start error", async () => {
    const fake = makeFake(git);
    const pending = readLastChangedDates(fake.runner, COMMIT, wanted("a.md"));
    fake.exit({
      exitCode: 0,
      startError: new GitCommandError(
        "log",
        "spawn",
        "Could not start git log.",
      ),
    });
    expect((await pending).status).toBe("unavailable");
  });

  const broken: [string, Buffer][] = [
    ["a garbage token", tokens("1000", "garbage", meta("M"), "a.md")],
    ["a path before any header", tokens(meta("M"), "a.md")],
    ["a header that is too long", tokens("1".repeat(13), meta("M"), "a.md")],
    ["a bad status letter", tokens("1000", meta("m"), "a.md")],
    ["an empty token", tokens("1000", "", meta("M"), "a.md")],
    [
      "a token over 64 KiB",
      Buffer.concat([
        tokens("1000"),
        Buffer.from("x".repeat(64 * 1024 + 1)),
        Buffer.from("\0"),
      ]),
    ],
    [
      "an endless token over 64 KiB",
      Buffer.concat([tokens("1000"), Buffer.from("x".repeat(64 * 1024 + 1))]),
    ],
  ];
  for (const [name, bytes] of broken) {
    it(`gives unavailable for ${name} and stops git`, async () => {
      const fake = makeFake(git);
      const pending = readLastChangedDates(
        fake.runner,
        COMMIT,
        wanted("a.md", "never.md"),
        { timeLimitMs: 20_000 },
      );
      fake.stdout.write(bytes);
      const result = await pending;
      expect(result).toEqual({ dates: new Map(), status: "unavailable" });
      expect(fake.stopCalls()).toBeGreaterThanOrEqual(1);
    });
  }

  it("gives unavailable for a whole path token over 64 KiB, even in one chunk", async () => {
    // A path token is accepted whatever it says, so only the size limit stops
    // it; without the limit the wanted path after it would be dated.
    const fake = makeFake(git);
    const pending = readLastChangedDates(fake.runner, COMMIT, wanted("a.md"), {
      timeLimitMs: 20_000,
    });
    fake.stdout.write(
      tokens("1000", meta("M"), "x".repeat(64 * 1024 + 1), meta("M"), "a.md"),
    );
    expect(await pending).toEqual({ dates: new Map(), status: "unavailable" });
    expect(fake.stopCalls()).toBeGreaterThanOrEqual(1);
  });

  it("gives unavailable when the output stops in the middle of a file entry", async () => {
    const fake = makeFake(git);
    const pending = readLastChangedDates(
      fake.runner,
      COMMIT,
      wanted("a.md", "b.md"),
    );
    await gitStarted();
    fake.stdout.write(tokens("1000", meta("M")));
    fake.exit({ exitCode: 0 });
    expect((await pending).status).toBe("unavailable");
  });

  it("accepts meta tokens with 64-character IDs (SHA-256 repos)", async () => {
    const fake = makeFake(git);
    const pending = readLastChangedDates(fake.runner, COMMIT, wanted("a.md"), {
      timeLimitMs: 20_000,
    });
    fake.stdout.write(tokens("1000", meta("M", ID64, ID64), "a.md"));
    const result = await pending;
    expect(result.status).toBe("complete");
    expect(result.dates.get("a.md")).toBe(1000);
  });

  it("lets the first (newest) commit win and counts D and rename-letter statuses", async () => {
    const fake = makeFake(git);
    const pending = readLastChangedDates(
      fake.runner,
      COMMIT,
      wanted("a.md", "d.md"),
      { timeLimitMs: 20_000 },
    );
    fake.stdout.write(
      tokens(
        "2000",
        meta("D"),
        "d.md",
        "1000",
        meta("M"),
        "d.md",
        meta("M"),
        "a.md",
      ),
    );
    const result = await pending;
    expect(result.dates.get("d.md")).toBe(2000);
    expect(result.dates.get("a.md")).toBe(1000);
  });
});
