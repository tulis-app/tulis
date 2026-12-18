import { PassThrough } from "node:stream";
import { createTestRepo, type TestRepo } from "@tulis/testkit";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { findGit, type GitExecutable } from "../git/find-git.js";
import {
  GitCommandError,
  createGitRunner,
  type GitExit,
  type GitProcess,
  type GitRunner,
} from "../git/git-runner.js";
import { readHistory } from "./read-history.js";

const T = 30_000;
const A = "aa".repeat(20);
const isMarkdown = (path: string): boolean => path.endsWith(".md");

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

describe("readHistory rejects bad options before git starts", () => {
  let git: GitExecutable;

  beforeAll(async () => {
    git = await findGit();
  });

  it("rejects bad options before git starts", async () => {
    const good = {
      runner: neverRuns(git),
      prodCommit: A,
      isDoc: isMarkdown,
      maxCommits: 5,
      bulkCommitMaxFiles: 50,
    };
    const bad: [string, object, RegExp][] = [
      ["a short ID", { prodCommit: "abc1234" }, /Not a full object ID/],
      ["a flag", { prodCommit: "--all" }, /Not a full object ID/],
      [
        "a flag as sinceCommit",
        { sinceCommit: "--all" },
        /Not a full object ID/,
      ],
      [
        "a short sinceCommit",
        { sinceCommit: "abc1234" },
        /Not a full object ID/,
      ],
      ["no commits", { maxCommits: 0 }, /integer of 1 or more/],
      ["half a commit", { maxCommits: 1.5 }, /integer of 1 or more/],
      ["a negative size", { maxBlobBytes: -1 }, /integer of 0 or more/],
      ["no bulk limit", { bulkCommitMaxFiles: 0 }, /integer of 1 or more/],
      [
        "half a bulk limit",
        { bulkCommitMaxFiles: 2.5 },
        /integer of 1 or more/,
      ],
      ["no time", { listTimeoutMs: 0 }, /integer of 1 or more/],
    ];
    for (const [name, change, message] of bad) {
      await expect(readHistory({ ...good, ...change }), name).rejects.toThrow(
        message,
      );
    }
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
      const result = await readHistory({
        runner,
        prodCommit: (await repo.git(["rev-parse", "HEAD"])).trim(),
        isDoc: isMarkdown,
        maxCommits: 10,
        bulkCommitMaxFiles: 50,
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
              inMarkup: false,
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
  /** The arguments of each `git log` started, in order. */
  readonly logArgs: (readonly string[])[];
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
    /** Exit code of the revert search (the second `git log`). */
    revertExit?: number;
    /** The listing finds no commits. */
    emptyListing?: boolean;
    docs?: number;
    /** Committer times of the listed commits, in order. Default: one, at 5. */
    times?: readonly number[];
    catFile: "exits-on-read" | "silent";
  },
): Fake {
  const starts: string[] = [];
  const logArgs: (readonly string[])[] = [];
  let blobInput: PassThrough | undefined;

  const logProcess = (revertSearch: boolean): GitProcess => {
    const stdout = new PassThrough();
    const exitCode = revertSearch
      ? (options.revertExit ?? 0)
      : (options.logExit ?? 0);
    const names = Array.from(
      { length: options.docs ?? 2 },
      (_, i) => `doc-${String(i)}.md`,
    );
    const records = names
      .map((name) => `:100644 100644 ${OLD} ${NEW} M\0${name}\0`)
      .join("");
    const output = (options.times ?? [5])
      .map((time, i) => {
        const id =
          options.times === undefined ? A : `${"1".repeat(39)}${String(i)}`;
        return `${id} ${String(time)}\0${records === "" ? "" : "\n"}${records}`;
      })
      .join("");
    if (exitCode === 0) {
      // The revert search finds no revert commits.
      const silent = revertSearch || options.emptyListing === true;
      stdout.end(Buffer.from(silent ? "" : output));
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
    start: (command, args) => {
      starts.push(command);
      if (command === "log") {
        logArgs.push(args);
        return logProcess(args.includes("--extended-regexp"));
      }
      return catFileProcess();
    },
  };
  return {
    runner,
    starts,
    logArgs,
    blobInputEnded: () => blobInput?.writableEnded === true,
  };
}

describe("readHistory closes the blob reader", () => {
  let git: GitExecutable;

  beforeAll(async () => {
    git = await findGit();
  });

  it("closes it when a read rejects, and rejects with that error", async () => {
    const fake = makeFake(git, { catFile: "exits-on-read" });
    const error: unknown = await readHistory({
      runner: fake.runner,
      prodCommit: A,
      isDoc: isMarkdown,
      maxCommits: 5,
      bulkCommitMaxFiles: 50,
    }).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(GitCommandError);
    // One reader for both docs, and git's input was ended.
    expect(fake.starts).toEqual(["log", "log", "cat-file"]);
    expect(fake.blobInputEnded()).toBe(true);
  });

  it("reads nothing from a commit with too many docs", async () => {
    const fake = makeFake(git, { docs: 1001, catFile: "exits-on-read" });
    const result = await readHistory({
      runner: fake.runner,
      prodCommit: A,
      isDoc: isMarkdown,
      maxCommits: 5,
      bulkCommitMaxFiles: 5000,
    });
    expect(result.commits).toEqual([]);
    expect(result.skippedCommits).toEqual([{ id: A, reason: "bulk" }]);
    expect(fake.starts).toEqual(["log", "log"]);
  });

  it("reads none of the docs of a bulk commit", async () => {
    const fake = makeFake(git, { docs: 3, catFile: "exits-on-read" });
    const result = await readHistory({
      runner: fake.runner,
      prodCommit: A,
      isDoc: isMarkdown,
      maxCommits: 5,
      bulkCommitMaxFiles: 2,
    });
    expect(result.commits).toEqual([]);
    expect(result.skippedCommits).toEqual([{ id: A, reason: "bulk" }]);
    // No blob reader was started, so no blob was asked for.
    expect(fake.starts).toEqual(["log", "log"]);

    // Control: at the limit the same commit is read.
    const control = makeFake(git, { docs: 3, catFile: "exits-on-read" });
    const error: unknown = await readHistory({
      runner: control.runner,
      prodCommit: A,
      isDoc: isMarkdown,
      maxCommits: 5,
      bulkCommitMaxFiles: 3,
    }).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(GitCommandError);
    expect(control.starts).toEqual(["log", "log", "cat-file"]);
  });

  it("does not search for reverts when the listing is empty", async () => {
    const fake = makeFake(git, { emptyListing: true, catFile: "silent" });
    const result = await readHistory({
      runner: fake.runner,
      prodCommit: A,
      isDoc: isMarkdown,
      maxCommits: 5,
      bulkCommitMaxFiles: 50,
    });
    expect(result.commits).toEqual([]);
    expect(result.skippedCommits).toEqual([]);
    expect(fake.starts).toEqual(["log"]);
  });

  it("searches for reverts in the same range and depth as the listing", async () => {
    const since = "d".repeat(40);
    const fake = makeFake(git, { catFile: "silent" });
    // The saved commit exists: the check for it answers at once.
    const runner = { ...fake.runner, run: () => Promise.resolve("") };
    await readHistory({
      runner,
      prodCommit: A,
      sinceCommit: since,
      isDoc: isMarkdown,
      maxCommits: 5,
      bulkCommitMaxFiles: 1,
    });
    const [listing, search] = fake.logArgs;
    expect(listing).toContain(`${since}..${A}`);
    expect(search).toContain(`${since}..${A}`);
    expect(search).toContain("--max-count=5");
  });

  it("limits the revert search to the listed times only when the listing reached its limit", async () => {
    const run = async (maxCommits: number): Promise<readonly string[]> => {
      // Times out of order: the smallest one is not the last.
      const fake = makeFake(git, {
        times: [900, 100, 500],
        docs: 0,
        catFile: "silent",
      });
      await readHistory({
        runner: fake.runner,
        prodCommit: A,
        isDoc: isMarkdown,
        maxCommits,
        bulkCommitMaxFiles: 50,
      });
      return fake.logArgs[1] ?? [];
    };
    const reached = await run(3);
    expect(reached.filter((arg) => arg.startsWith("--since"))).toEqual([
      "--since=@100",
    ]);
    const notReached = await run(4);
    expect(notReached.some((arg) => arg.startsWith("--since"))).toBe(false);
  });

  it("rejects when the revert search fails, and reads no doc", async () => {
    const fake = makeFake(git, { revertExit: 128, catFile: "silent" });
    const error: unknown = await readHistory({
      runner: fake.runner,
      prodCommit: A,
      isDoc: isMarkdown,
      maxCommits: 5,
      bulkCommitMaxFiles: 50,
    }).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(GitCommandError);
    expect(fake.starts).toEqual(["log", "log"]);
  });

  it("starts no blob reader when the listing rejects", async () => {
    const fake = makeFake(git, { logExit: 128, catFile: "silent" });
    const error: unknown = await readHistory({
      runner: fake.runner,
      prodCommit: A,
      isDoc: isMarkdown,
      maxCommits: 5,
      bulkCommitMaxFiles: 50,
    }).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(GitCommandError);
    expect(fake.starts).toEqual(["log"]);
  });
});
