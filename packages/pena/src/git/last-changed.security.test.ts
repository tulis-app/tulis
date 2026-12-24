import { chmodSync, existsSync, mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import {
  cloneTestRepo,
  createTestRepo,
  expectFasterThanAsync,
  type TestRepo,
  isGitAtLeast,
} from "@tulis/testkit";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { findGit, type GitExecutable } from "./find-git.js";
import { createGitRunner, type GitExit, type GitRunner } from "./git-runner.js";
import { readLastChangedDates } from "./last-changed.js";

const T = 30_000;
const isWindows = process.platform === "win32";

function at(day: number): number {
  return Date.UTC(2026, 0, 1 + day) / 1000;
}

function when(day: number): Date {
  return new Date(at(day) * 1000);
}

describe("readLastChangedDates security", () => {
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

  /** Adds a file to the index only, so names the disk can't hold still work. */
  async function stageByName(repo: TestRepo, name: string): Promise<void> {
    await repo.git(["config", "core.protectNTFS", "false"]);
    repo.writeFile("blob-source.tmp", "content\n");
    const id = (
      await repo.git(["hash-object", "-w", "--", "blob-source.tmp"])
    ).trim();
    await repo.git([
      "update-index",
      "--add",
      "--cacheinfo",
      `100644,${id},${name}`,
    ]);
  }

  it(
    "dates docs named like flags, with spaces, a leading newline, a tab or non-ASCII letters",
    async () => {
      const repo = await newRepo();
      const plain = [
        "--output=x.md",
        "-p.md",
        "with space.md",
        "café/über 日本.md",
      ];
      const odd = ["\nlead.md", "tab\tname.md"];
      await repo.commit({
        message: "plain",
        files: Object.fromEntries(plain.map((name) => [name, "x\n"])),
        date: when(0),
      });
      await repo.commit({
        message: "touch flag-like",
        files: { "--output=x.md": "y\n" },
        date: when(3),
      });

      for (const name of odd) {
        await stageByName(repo, name);
      }
      await repo.git(["commit", "-q", "-m", "odd names"]);
      const oddTime = Number(
        (await repo.git(["log", "-1", "--format=%ct"])).trim(),
      );
      const result = await readLastChangedDates(
        createGitRunner(git, repo.dir),
        await head(repo),
        new Set([...plain, ...odd]),
        { timeLimitMs: 20_000 },
      );
      expect(result.status).toBe("complete");
      expect(result.dates.get("--output=x.md")).toBe(at(3));
      expect(result.dates.get("-p.md")).toBe(at(0));
      expect(result.dates.get("with space.md")).toBe(at(0));
      expect(result.dates.get("café/über 日本.md")).toBe(at(0));
      expect(result.dates.get("\nlead.md")).toBe(oddTime);
      expect(result.dates.get("tab\tname.md")).toBe(oddTime);
      // Nothing was written by a flag-like name.
      expect(existsSync(join(repo.dir, "x.md"))).toBe(false);
    },
    T,
  );

  it(
    "control: plain git does treat a flag-like name as an option when it is an argument",
    async () => {
      const repo = await newRepo();
      await repo.commit({
        message: "one",
        files: { "a.md": "a\n" },
        date: when(0),
      });
      await repo.git(["log", "-1", "--output=control.txt"]);
      expect(existsSync(join(repo.dir, "control.txt"))).toBe(true);
    },
    T,
  );

  it(
    "keeps rename output readable when diff.renames=copies is set in the repo",
    async () => {
      const repo = await newRepo();
      await repo.git(["config", "diff.renames", "copies"]);
      await repo.commit({
        message: "add",
        files: { "old.md": "same content, long enough to match\n" },
        date: when(0),
      });
      await repo.git(["mv", "old.md", "new.md"]);
      await repo.commit({ message: "rename", date: when(1) });
      // Control: plain git shows a rename record (two paths).
      const plain = await repo.git([
        "log",
        "-1",
        "--raw",
        "-z",
        "--format=%ct",
      ]);
      expect(plain).toMatch(/ R100\0old\.md\0new\.md\0/);

      const result = await readLastChangedDates(
        createGitRunner(git, repo.dir),
        await head(repo),
        new Set(["old.md", "new.md"]),
        { timeLimitMs: 20_000 },
      );
      expect(result.status).toBe("complete");
      expect(result.dates.get("new.md")).toBe(at(1));
      expect(result.dates.get("old.md")).toBe(at(1));
    },
    T,
  );

  it(
    "ignores diff.relative=true when git runs from a subfolder",
    async () => {
      const repo = await newRepo();
      await repo.git(["config", "diff.relative", "true"]);
      await repo.commit({
        message: "zero",
        files: { "other.txt": "o\n" },
        date: when(-1),
      });
      await repo.commit({
        message: "one",
        files: { "top.md": "t\n", "docs/x.md": "x\n" },
        date: when(0),
      });
      const subfolder = join(repo.dir, "docs");
      mkdirSync(subfolder, { recursive: true });
      const runner = createGitRunner(git, subfolder);
      const commit = await head(repo);
      // Control: plain git from the subfolder follows the config. Older git has
      // no diff.relative setting, so there is nothing to show there.
      if (isGitAtLeast(2, 32)) {
        const plain = await repo.git([
          "-C",
          "docs",
          "log",
          "--raw",
          "-z",
          "--format=%ct",
          commit,
        ]);
        expect(plain).not.toContain("top.md");
      }

      const result = await readLastChangedDates(
        runner,
        commit,
        new Set(["top.md", "docs/x.md"]),
        { timeLimitMs: 20_000 },
      );
      expect(result.status).toBe("complete");
      expect(result.dates.get("top.md")).toBe(at(0));
      expect(result.dates.get("docs/x.md")).toBe(at(0));
    },
    T,
  );

  it(
    "never runs the program behind log.showSignature",
    { skip: isWindows, timeout: T },
    async () => {
      // A shell script as gpg.program: POSIX only.
      const repo = await newRepo();
      await repo.git(["config", "log.showSignature", "true"]);
      repo.writeFile("gpg.sh", `#!/bin/sh\ntouch "${join(repo.dir, "RAN")}"\n`);
      await repo.git(["config", "gpg.program", join(repo.dir, "gpg.sh")]);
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
      const raw = await repo.git(["cat-file", "commit", "HEAD"]);
      const signed = raw.replace(
        /^(committer .*\n)/m,
        "$1gpgsig -----BEGIN PGP SIGNATURE-----\n \n abc\n -----END PGP SIGNATURE-----\n",
      );
      repo.writeFile("signed.tmp", signed);
      const id = (
        await repo.git([
          "hash-object",
          "-t",
          "commit",
          "-w",
          "--literally",
          "--",
          "signed.tmp",
        ])
      ).trim();
      chmodSync(join(repo.dir, "gpg.sh"), 0o755);

      // Control: plain git runs the program for a signed commit.
      await repo.git(["log", "-1", id]);
      expect(existsSync(join(repo.dir, "RAN"))).toBe(true);
      rmSync(join(repo.dir, "RAN"));

      const result = await readLastChangedDates(
        createGitRunner(git, repo.dir),
        id,
        new Set(["a.md"]),
        { timeLimitMs: 20_000 },
      );
      expect(result.status).toBe("complete");
      expect(result.dates.get("a.md")).toBe(at(0));
      expect(existsSync(join(repo.dir, "RAN"))).toBe(false);
    },
  );

  it(
    "reads a partial clone without downloading anything",
    async () => {
      const source = await newRepo();
      await source.commit({
        message: "one",
        files: { "a.md": "one\n", "b.md": "b\n" },
        date: when(0),
      });
      await source.commit({
        message: "two",
        files: { "a.md": "two\n" },
        date: when(1),
      });
      await source.commit({
        message: "three",
        files: { "a.md": "three\n" },
        date: when(2),
      });
      const clone = await cloneTestRepo(source, { partial: true });
      repos.push(clone);
      await clone.git(["config", "protocol.file.allow", "always"]);
      const countMissing = async (): Promise<number> => {
        const out = await clone.git([
          "rev-list",
          "--objects",
          "--all",
          "--missing=print",
        ]);
        return out.split(/\r?\n/).filter((line) => line.startsWith("?")).length;
      };
      const before = await countMissing();
      expect(before).toBeGreaterThan(0);

      const result = await readLastChangedDates(
        createGitRunner(git, clone.dir),
        await head(clone),
        new Set(["a.md", "b.md"]),
        { timeLimitMs: 20_000 },
      );
      // git 2.45 and later can be told not to download. Some older versions try
      // to download file contents before comparing, which Tulis blocks. Then
      // there are no dates at all, never some.
      if (!isGitAtLeast(2, 45) && result.status === "unavailable") {
        expect(result.dates.size).toBe(0);
      } else {
        expect(result.status).toBe("complete");
        expect(result.dates.get("a.md")).toBe(at(2));
        expect(result.dates.get("b.md")).toBe(at(0));
      }
      expect(await countMissing()).toBe(before);
    },
    T,
  );
});

interface Fake {
  readonly runner: GitRunner;
  readonly stdout: PassThrough;
  readonly stopCalls: () => number;
  readonly starts: () => number;
  readonly exit: (exit: Partial<GitExit>) => void;
}

/** Lets the parent check finish, so `git log` has been started. */
async function gitStarted(): Promise<void> {
  await new Promise<void>((resolve) => {
    setImmediate(resolve);
  });
}

function makeFake(git: GitExecutable): Fake {
  const stdout = new PassThrough();
  const stdin = new PassThrough();
  let stops = 0;
  let starts = 0;
  let resolveExit: (exit: GitExit) => void = () => undefined;
  const exited = new Promise<GitExit>((resolve) => {
    resolveExit = resolve;
  });
  const real = createGitRunner(git, process.cwd());
  const runner: GitRunner = {
    ...real,
    // The commit has a parent, so the history is read.
    run: () => Promise.resolve(`${"e".repeat(40)}\n`),
    start: () => {
      starts += 1;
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
    starts: () => starts,
    exit: (exit) => {
      resolveExit({ exitCode: 0, signal: null, stderr: "", ...exit });
    },
  };
}

describe("readLastChangedDates input checks and limits", () => {
  let git: GitExecutable;

  beforeAll(async () => {
    git = await findGit();
  });

  it("rejects a bad prodCommit before git starts", async () => {
    const fake = makeFake(git);
    for (const bad of ["abc1234", "--all", "HEAD", "", `${"a".repeat(40)}\n`]) {
      await expect(
        readLastChangedDates(fake.runner, bad, new Set(["a.md"])),
      ).rejects.toThrow(/Not a full object ID/);
    }
    // Also with no paths: the ID is checked first.
    await expect(
      readLastChangedDates(fake.runner, "HEAD", new Set()),
    ).rejects.toThrow(/Not a full object ID/);
    expect(fake.starts()).toBe(0);
  });

  it("rejects bad limits before git starts", async () => {
    const fake = makeFake(git);
    const commit = "a".repeat(40);
    for (const options of [
      { timeLimitMs: 0 },
      { timeLimitMs: -5 },
      { timeLimitMs: 1.5 },
      { maxCommits: 0 },
      { maxCommits: Number.NaN },
      { maxCommits: Number.POSITIVE_INFINITY },
    ]) {
      await expect(
        readLastChangedDates(fake.runner, commit, new Set(["a.md"]), options),
      ).rejects.toThrow(/integer of 1 or more/);
    }
    expect(fake.starts()).toBe(0);
  });

  it("stops at the time limit on an endless stream of valid commits with no wanted path", async () => {
    const meta = `\n:100644 100644 ${"a".repeat(40)} ${"b".repeat(40)} M`;
    const block = Buffer.from(`1000\0${meta}\0other.md\0`.repeat(500));
    // Guard: catches a hang (the stream floods the event loop, so the timer
    // must still fire). The limit is 40 times the 100 ms time limit, and
    // about 40 times the alone time of 100 ms.
    await expectFasterThanAsync(
      async () => {
        const fake = makeFake(git);
        let written = 0;
        let running = true;
        const pump = (): void => {
          if (!running) {
            return;
          }
          fake.stdout.write(block);
          written += block.length;
          setImmediate(pump);
        };
        const pending = readLastChangedDates(
          fake.runner,
          "a".repeat(40),
          new Set(["wanted.md"]),
          { timeLimitMs: 100 },
        );
        // Start the stream only once git has started, or a backlog builds up.
        await gitStarted();
        pump();
        const result = await pending;
        running = false;
        expect(result).toEqual({ dates: new Map(), status: "limited" });
        expect(fake.stopCalls()).toBe(1);
        expect(written).toBeGreaterThan(block.length);
      },
      4000,
      { label: "stop at the time limit" },
    );
  });

  it("keeps no more than one token of bytes: an endless unterminated stream is unavailable", async () => {
    const fake = makeFake(git);
    const pending = readLastChangedDates(
      fake.runner,
      "a".repeat(40),
      new Set(["wanted.md"]),
      { timeLimitMs: 20_000 },
    );
    await gitStarted();
    const chunk = Buffer.alloc(16 * 1024, 0x61);
    for (let i = 0; i < 8; i += 1) {
      fake.stdout.write(chunk);
    }
    expect(await pending).toEqual({ dates: new Map(), status: "unavailable" });
    expect(fake.stopCalls()).toBeGreaterThanOrEqual(1);
  });
});
