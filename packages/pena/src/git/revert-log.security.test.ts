import { chmodSync, existsSync, rmSync } from "node:fs";
import { join } from "node:path";
import { createTestRepo, type TestRepo } from "@tulis/testkit";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { findGit, type GitExecutable } from "./find-git.js";
import { GitCommandError, createGitRunner } from "./git-runner.js";
import {
  makeFakeGitLog,
  type FakeGitLog,
} from "../test-support/fake-git-log.js";
import { listRevertCommits } from "./revert-log.js";

const T = 30_000;
const isWindows = process.platform === "win32";
const ID_A = "a".repeat(40);
const ID_B = "b".repeat(40);
const SECRET = "SECRET-MESSAGE-TEXT";

async function started(): Promise<void> {
  await new Promise<void>((resolve) => {
    setImmediate(resolve);
  });
}

describe("listRevertCommits in real repos", () => {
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

  async function newRepo(
    config: Readonly<Record<string, string>> = {},
  ): Promise<TestRepo> {
    const repo = await createTestRepo({ branch: "main", config });
    repos.push(repo);
    return repo;
  }

  async function head(repo: TestRepo): Promise<string> {
    return (await repo.git(["rev-parse", "HEAD"])).trim();
  }

  async function list(repo: TestRepo): Promise<readonly string[]> {
    const reverts = await listRevertCommits(createGitRunner(git, repo.dir), {
      prodCommit: await head(repo),
      maxCommits: 100,
    });
    return reverts.map((revert) => `${revert.id}:${revert.revertedIds.join()}`);
  }

  it(
    "ignores grep.patternType and log.showSignature settings",
    { skip: isWindows, timeout: T },
    async () => {
      for (const patternType of ["perl", "basic", "fixed"]) {
        const repo = await newRepo({
          "grep.patternType": patternType,
          "log.showSignature": "true",
        });
        repo.writeFile(
          "gpg.sh",
          `#!/bin/sh\ntouch "${join(repo.dir, "RAN")}"\n`,
        );
        chmodSync(join(repo.dir, "gpg.sh"), 0o755);
        await repo.git(["config", "gpg.program", join(repo.dir, "gpg.sh")]);
        await repo.commit({ message: "one", files: { "a.md": "1" } });
        await repo.git([
          "commit",
          "-q",
          "--allow-empty",
          "-m",
          'Revert "one"',
          "-m",
          `This reverts commit ${ID_A}.`,
        ]);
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
        await repo.git(["update-ref", "refs/heads/main", id]);

        if (patternType === "basic") {
          // Control: with this setting plain git does not read the pattern
          // the way we mean it, so the repeat count is not understood.
          const plain = await repo.git([
            "log",
            "--format=%H",
            `--grep=^This reverts commit [0-9a-f]{40}`,
          ]);
          expect(plain.trim()).toBe("");
        }
        // Control: plain git runs the signature program.
        await repo.git(["log", "-1", id]);
        expect(existsSync(join(repo.dir, "RAN"))).toBe(true);
        rmSync(join(repo.dir, "RAN"));

        expect(await list(repo)).toEqual([`${id}:${ID_A}`]);
        expect(existsSync(join(repo.dir, "RAN"))).toBe(false);
      }
    },
  );

  it(
    "does not make a revert from message text that looks like a record or an ID",
    async () => {
      const repo = await newRepo();
      await repo.commit({ message: "one", files: { "a.md": "1" } });
      const first = await head(repo);
      await repo.git([
        "commit",
        "-q",
        "--allow-empty",
        "-m",
        "Plain title",
        "-m",
        `${ID_A}\n${ID_B}\n\n${ID_A} Revert "fake"\n${ID_B}\n Revert "indented"\n${first}\n${first}\n${ID_B}\nRevert "x"`,
      ]);
      expect(await list(repo)).toEqual([]);

      // A real revert after it is still read on its own.
      await repo.git([
        "commit",
        "-q",
        "--allow-empty",
        "-m",
        'Revert "Plain title"',
        "-m",
        `This reverts commit ${first}.`,
      ]);
      expect(await list(repo)).toEqual([`${await head(repo)}:${first}`]);
    },
    T,
  );

  it(
    "gives the same answer as plain git for the message of a crafted commit",
    async () => {
      // Control: git stops a message at a NUL byte, so a message cannot hold
      // a record break. Build a commit whose body has one.
      const repo = await newRepo();
      await repo.commit({ message: "one", files: { "a.md": "1" } });
      const raw = await repo.git(["cat-file", "commit", "HEAD"]);
      const tree = /^tree ([0-9a-f]+)/m.exec(raw)?.[1] ?? "";
      const author = /^author .*$/m.exec(raw)?.[0] ?? "";
      const committer = /^committer .*$/m.exec(raw)?.[0] ?? "";
      repo.writeFile(
        "crafted.tmp",
        `tree ${tree}\nparent ${await head(repo)}\n${author}\n${committer}\n\nPlain title\n\nbefore\0${ID_A}\0Revert "fake"\n`,
      );
      const id = (
        await repo.git([
          "hash-object",
          "-t",
          "commit",
          "-w",
          "--literally",
          "--",
          "crafted.tmp",
        ])
      ).trim();
      await repo.git(["update-ref", "refs/heads/main", id]);
      const plain = await repo.git(["log", "-1", "--format=%B", id]);
      expect(plain).toContain("before");
      expect(plain).not.toContain("fake");
      expect(await list(repo)).toEqual([]);
    },
    T,
  );
});

describe("listRevertCommits broken output", () => {
  let git: GitExecutable;

  beforeAll(async () => {
    git = await findGit();
  });

  async function rejection(
    fake: FakeGitLog,
    maxCommits = 50,
  ): Promise<GitCommandError> {
    const error = await listRevertCommits(fake.runner, {
      prodCommit: ID_A,
      maxCommits,
    }).then(
      () => undefined,
      (caught: unknown) => caught,
    );
    if (!(error instanceof GitCommandError)) {
      throw new Error("Expected a GitCommandError");
    }
    return error;
  }

  const cases: readonly [string, string, number?][] = [
    ["an ID of the wrong length", `${"a".repeat(64)}\0Revert "x"\0`],
    ["an ID that is not hex", `${"g".repeat(40)}\0Revert "x"\0`],
    ["an upper-case ID", `${"A".repeat(40)}\0Revert "x"\0`],
    ["message text where an ID belongs", `${SECRET}\0Revert "x"\0`],
    ["an empty ID", `\0Revert "x"\0`],
    ["an ID with no message", `${ID_A}\0`],
    ["output that ends inside a message", `${ID_A}\0Revert "x"`],
    [
      "more commits than were asked for",
      `${ID_A}\0Revert "x"\0${ID_B}\0Revert "y"\0`,
      1,
    ],
  ];

  for (const [name, output, maxCommits] of cases) {
    it(`fails with a safe error for ${name}`, async () => {
      const fake = makeFakeGitLog(git, {
        onStart: (f) => {
          f.write(Buffer.from(output));
          f.exit();
        },
      });
      const error = await rejection(fake, maxCommits);
      expect(error.failure).toBe("exit");
      expect(error.message).toBe("The revert output could not be read.");
      expect(error.message).not.toContain(SECRET);
      expect(error.stderr).not.toContain(SECRET);
    });
  }

  it("never puts git's own text in the error", async () => {
    const fake = makeFakeGitLog(git, {
      onStart: (f) => {
        f.exit({ exitCode: 128, stderr: SECRET });
      },
    });
    const error = await rejection(fake);
    expect(error.failure).toBe("exit");
    expect(error.exitCode).toBe(128);
    expect(error.message).not.toContain(SECRET);
    expect(error.stderr).not.toContain(SECRET);
  });

  it("asks git for a fixed set of patterns and flags", async () => {
    const fake = makeFakeGitLog(git, {
      onStart: (f) => {
        f.exit();
      },
    });
    await listRevertCommits(fake.runner, {
      prodCommit: ID_A,
      sinceCommit: ID_B,
      maxCommits: 7,
    });
    const [args] = fake.startedArgs();
    expect(args).toEqual([
      "--no-merges",
      "--no-color",
      "--no-show-signature",
      "--encoding=UTF-8",
      "--extended-regexp",
      '--grep=^Revert "',
      "--grep=^This reverts commit [0-9a-f]{40}",
      "-z",
      "--format=%H%x00%B",
      "--max-count=7",
      `${ID_B}..${ID_A}`,
    ]);
  });

  it("reads a record split across many small chunks", async () => {
    const fake = makeFakeGitLog(git, {
      onStart: (f) => {
        for (const byte of Buffer.from(
          `${ID_B}\0Revert "x"\n\nThis reverts commit ${ID_A}.\n\0`,
        )) {
          f.write(Buffer.from([byte]));
        }
        f.exit();
      },
    });
    expect(
      await listRevertCommits(fake.runner, { prodCommit: ID_A, maxCommits: 5 }),
    ).toEqual([{ id: ID_B, revertedIds: [ID_A] }]);
  });
});

describe("listRevertCommits timeout", () => {
  let git: GitExecutable;

  beforeAll(async () => {
    git = await findGit();
  });

  it("stops git on timeout and answers only after git has exited", async () => {
    const fake = makeFakeGitLog(git, { stopDelayMs: 30 });
    const outcome = listRevertCommits(fake.runner, {
      prodCommit: ID_A,
      maxCommits: 5,
      timeoutMs: 20,
    }).then(
      () => "resolved",
      (error: unknown) => error,
    );
    const error = await outcome;
    fake.events.push("settled");
    if (!(error instanceof GitCommandError)) {
      throw new Error("Expected a GitCommandError");
    }
    expect(error.failure).toBe("timeout");
    expect(error.command).toBe("log");
    expect(fake.stopCalls()).toBe(1);
    expect(fake.events).toEqual(["stop", "exited", "settled"]);
  });

  it("also waits for git to exit after broken output", async () => {
    const fake = makeFakeGitLog(git, { stopDelayMs: 30 });
    const outcome = listRevertCommits(fake.runner, {
      prodCommit: ID_A,
      maxCommits: 5,
    }).then(
      () => "resolved",
      (error: unknown) => error,
    );
    await started();
    fake.write(Buffer.from(`${SECRET}\0x\0`));
    const error = await outcome;
    fake.events.push("settled");
    expect(error).toBeInstanceOf(GitCommandError);
    expect(fake.events).toEqual(["stop", "exited", "settled"]);
  });
});
