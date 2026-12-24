import {
  cloneTestRepo,
  createTestRepo,
  expectFasterThanAsync,
  expectLinearTime,
  type TestRepo,
  isGitAtLeast,
} from "@tulis/testkit";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import type { HistoryCommit } from "../history/history-model.js";
import { findGit, type GitExecutable } from "./find-git.js";
import {
  GitCommandError,
  createGitRunner,
  type GitRunner,
} from "./git-runner.js";
import {
  makeFakeGitLog,
  type FakeGitLog,
} from "../test-support/fake-git-log.js";
import { HistoryLogParser, listHistoryCommits } from "./history-log.js";

const T = 30_000;
const isMarkdown = (path: string): boolean => path.endsWith(".md");

describe("listHistoryCommits paths in real repos", () => {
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
    const repo = await createTestRepo({ branch: "main" });
    repos.push(repo);
    return repo;
  }

  async function listAll(repo: TestRepo): Promise<readonly HistoryCommit[]> {
    const listing = await listHistoryCommits(createGitRunner(git, repo.dir), {
      prodCommit: (await repo.git(["rev-parse", "HEAD"])).trim(),
      isDoc: isMarkdown,
      maxCommits: 100,
    });
    if (listing.kind !== "listed") {
      throw new Error("Expected a listing");
    }
    return listing.commits;
  }

  /** Puts an entry in the index only, so names the disk can't hold still work. */
  async function stage(
    repo: TestRepo,
    mode: string,
    id: string,
    name: string,
  ): Promise<void> {
    await repo.git(["config", "core.protectNTFS", "false"]);
    await repo.git([
      "update-index",
      "--add",
      "--replace",
      "--cacheinfo",
      `${mode},${id},${name}`,
    ]);
  }

  async function blobOf(repo: TestRepo, content: string): Promise<string> {
    repo.writeFile("blob-source.tmp", content);
    return (
      await repo.git(["hash-object", "-w", "--", "blob-source.tmp"])
    ).trim();
  }

  it(
    "lists docs named like flags, with spaces or with a line break in the name",
    async () => {
      const repo = await newRepo();
      const names = ["--output=x.md", "-p.md", "with space.md"];
      await repo.commit({
        message: "plain",
        files: Object.fromEntries(names.map((name) => [name, "x\n"])),
      });
      const blob = await blobOf(repo, "x\n");
      await stage(repo, "100644", blob, "line\nbreak.md");
      await repo.git(["commit", "-q", "-m", "odd"]);

      const commits = await listAll(repo);
      expect(commits[0]?.docChanges.map((c) => c.path)).toEqual([
        "line\nbreak.md",
      ]);
      expect(commits[1]?.docChanges.map((c) => c.path)).toEqual(names);
      expect(commits.map((c) => c.filesChanged)).toEqual([1, 3]);

      // Control: git itself lists the name with its line break.
      const raw = await repo.git(["show", "-z", "--raw", "--format=", "HEAD"]);
      expect(raw).toContain("line\nbreak.md");
    },
    T,
  );

  it(
    "does not list links or submodules as doc changes but counts them",
    async () => {
      const repo = await newRepo();
      const target = await blobOf(repo, "a.md");
      const fileBlob = await blobOf(repo, "text\n");
      await stage(repo, "120000", target, "link.md");
      await stage(repo, "160000", "3".repeat(40), "vendor.md");
      await stage(repo, "100644", fileBlob, "real.md");
      await repo.git(["commit", "-q", "-m", "mixed"]);

      const [commit] = await listAll(repo);
      expect(commit?.filesChanged).toBe(3);
      expect(commit?.docChanges.map((c) => c.path)).toEqual(["real.md"]);

      // Control: git does report the link and the submodule.
      const raw = await repo.git(["show", "-z", "--raw", "--format=", "HEAD"]);
      expect(raw).toContain("link.md");
      expect(raw).toContain("vendor.md");
    },
    T,
  );

  it(
    "reads a file that became a link as a deleted doc, and back as an added doc",
    async () => {
      const repo = await newRepo();
      const fileBlob = await blobOf(repo, "text\n");
      const linkBlob = await blobOf(repo, "elsewhere");
      await stage(repo, "100644", fileBlob, "swap.md");
      await repo.git(["commit", "-q", "-m", "file"]);
      await stage(repo, "120000", linkBlob, "swap.md");
      await repo.git(["commit", "-q", "-m", "link"]);
      await stage(repo, "100644", fileBlob, "swap.md");
      await repo.git(["commit", "-q", "-m", "file again"]);

      const kinds = (await listAll(repo)).map((c) =>
        c.docChanges.map((change) => change.kind),
      );
      expect(kinds).toEqual([["added"], ["deleted"], ["added"]]);
    },
    T,
  );

  it(
    "downloads nothing in a partial clone",
    async () => {
      const source = await newRepo();
      await source.commit({
        message: "one",
        files: { "a.md": "one", "b.md": "the old text of the doc\n" },
      });
      await source.commit({ message: "two", files: { "a.md": "two" } });
      await source.commit({ message: "three", files: { "a.md": "three" } });
      // A delete next to an add is what rename detection would read blobs for.
      await source.commit({
        message: "four",
        files: { "c.md": "the old text of the doc, reworded\n" },
        remove: ["b.md"],
      });
      const clone = await cloneTestRepo(source, { partial: true });
      repos.push(clone);
      const countMissing = async (): Promise<number> =>
        (await clone.git(["rev-list", "--objects", "--all", "--missing=print"]))
          .split("\n")
          .filter((line) => line.startsWith("?")).length;
      const before = await countMissing();
      expect(before).toBeGreaterThan(0);

      // git 2.45 and later can be told not to download. Some older versions try
      // to download file contents before comparing, which Tulis blocks. Then
      // the answer is an error, never part of a list.
      try {
        const commits = await listAll(clone);
        expect(commits).toHaveLength(4);
        expect(commits.map((c) => c.docChanges.length)).toEqual([2, 1, 1, 2]);
      } catch (error) {
        if (isGitAtLeast(2, 45) || !(error instanceof GitCommandError)) {
          throw error;
        }
        expect(error).toMatchObject({ failure: "exit", exitCode: 128 });
      }
      expect(await countMissing()).toBe(before);
    },
    T,
  );
});

const ZERO = "0".repeat(40);
const OLD = "1".repeat(40);
const NEW = "2".repeat(40);
const ID_A = "a".repeat(40);
const SECRET = "SECRET-DOC-TEXT";

function header(id: string, time: number): string {
  return `${id} ${String(time)}\0`;
}

function added(path: string, first: boolean): string {
  return `${first ? "\n" : ""}:000000 100644 ${ZERO} ${NEW} A\0${path}\0`;
}

function crafted(...entries: string[]): Buffer {
  return Buffer.from(entries.join(""));
}

function options(extra: { maxCommits?: number; timeoutMs?: number } = {}): {
  prodCommit: string;
  isDoc: (path: string) => boolean;
  maxCommits: number;
  timeoutMs?: number;
} {
  return { prodCommit: ID_A, isDoc: isMarkdown, maxCommits: 50, ...extra };
}

async function started(): Promise<void> {
  await new Promise<void>((resolve) => {
    setImmediate(resolve);
  });
}

describe("listHistoryCommits crafted paths", () => {
  let git: GitExecutable;

  beforeAll(async () => {
    git = await findGit();
  });

  it("counts unsafe and undecodable paths but never lists them as docs", async () => {
    const fake = makeFakeGitLog(git);
    const pending = listHistoryCommits(fake.runner, options());
    await started();
    const replacement = String.fromCodePoint(0xfffd);
    fake.write(
      crafted(
        header(ID_A, 1),
        added("../escape.md", true),
        added(".git/hooks/x.md", false),
        added("docs/.GIT/x.md", false),
        added(`bad${replacement}name.md`, false),
        added("back\\slash.md", false),
        added("/absolute.md", false),
        added("ok.md", false),
      ),
    );
    fake.exit();
    const listing = await pending;
    const commit = listing.kind === "listed" ? listing.commits[0] : undefined;
    expect(commit?.filesChanged).toBe(7);
    expect(commit?.docChanges.map((c) => c.path)).toEqual(["ok.md"]);
  });

  it("reads the token after a raw record as a path whatever it looks like", async () => {
    const fake = makeFakeGitLog(git);
    const pending = listHistoryCommits(fake.runner, {
      ...options(),
      isDoc: () => true,
    });
    await started();
    // These names look like a header and like a raw record.
    const lookalike = `${"b".repeat(40)} 99`;
    const record = `:100644 100644 ${OLD} ${NEW} M`;
    fake.write(
      crafted(header(ID_A, 1), added(lookalike, true), added(record, false)),
    );
    fake.exit();
    const listing = await pending;
    const commit = listing.kind === "listed" ? listing.commits[0] : undefined;
    expect(commit?.docChanges.map((c) => c.path)).toEqual([lookalike, record]);
    expect(listing.kind === "listed" && listing.commits).toHaveLength(1);
  });

  it("keeps a path that starts with a byte order mark as it is", async () => {
    const fake = makeFakeGitLog(git);
    const pending = listHistoryCommits(fake.runner, options());
    await started();
    const name = `${String.fromCodePoint(0xfeff)}a.md`;
    fake.write(crafted(header(ID_A, 1), added(name, true)));
    fake.exit();
    const listing = await pending;
    expect(
      listing.kind === "listed" && listing.commits[0]?.docChanges[0]?.path,
    ).toBe(name);
  });
});

describe("listHistoryCommits broken output", () => {
  let git: GitExecutable;

  beforeAll(async () => {
    git = await findGit();
  });

  /** Starts a listing and gives back the GitCommandError it rejects with. */
  async function rejection(
    fake: FakeGitLog,
    maxCommits = 50,
  ): Promise<GitCommandError> {
    const error = await listHistoryCommits(
      fake.runner,
      options({ maxCommits }),
    ).then(
      () => undefined,
      (caught: unknown) => caught,
    );
    if (!(error instanceof GitCommandError)) {
      throw new Error("Expected a GitCommandError");
    }
    return error;
  }

  const cases: readonly [string, (fake: FakeGitLog) => void, number?][] = [
    [
      "an unknown token",
      (fake) => {
        fake.write(crafted(header(ID_A, 1), `${SECRET} unknown\0`));
        fake.exit();
      },
    ],
    [
      "a header with an id of the wrong length",
      (fake) => {
        fake.write(crafted(`${"a".repeat(64)} 1\0`));
        fake.exit();
      },
    ],
    [
      "a raw record before any header",
      (fake) => {
        fake.write(crafted(added(SECRET, true)));
        fake.exit();
      },
    ],
    [
      "a raw record whose modes and ids disagree",
      (fake) => {
        fake.write(
          crafted(
            header(ID_A, 1),
            `\n:000000 100644 ${NEW} ${NEW} A\0${SECRET}\0`,
          ),
        );
        fake.exit();
      },
    ],
    [
      "a path missing at the end",
      (fake) => {
        fake.write(
          crafted(header(ID_A, 1), `\n:000000 100644 ${ZERO} ${NEW} A\0`),
        );
        fake.exit();
      },
    ],
    [
      "output that ends in the middle of a token",
      (fake) => {
        fake.write(crafted(header(ID_A, 1), `\n:000000 100644 ${SECRET}`));
        fake.exit();
      },
    ],
    [
      "more commits than were asked for",
      (fake) => {
        fake.write(crafted(header(ID_A, 1), header("b".repeat(40), 2)));
        fake.exit();
      },
      1,
    ],
    [
      "a path token over 64 KiB",
      (fake) => {
        // A path git could really write, so only the cap refuses it.
        const long = `${"a".repeat(64 * 1024)}.md`;
        fake.write(crafted(header(ID_A, 1), added(long, true)));
        fake.exit();
      },
    ],
    [
      "an endless run of bytes with no separator",
      (fake) => {
        const chunk = Buffer.alloc(16 * 1024, 0x61);
        for (let i = 0; i < 8; i += 1) {
          fake.write(chunk);
        }
      },
    ],
    [
      "a non-zero exit",
      (fake) => {
        fake.write(crafted(header(ID_A, 1)));
        fake.exit({ exitCode: 128, stderr: `fatal: ${SECRET}` });
      },
    ],
  ];

  it.each(cases)(
    "rejects with a GitCommandError and no output text for %s",
    async (_name, play, maxCommits) => {
      const fake = makeFakeGitLog(git);
      const failed = rejection(fake, maxCommits);
      await started();
      play(fake);
      const error = await failed;
      expect(error.command).toBe("log");
      expect(error.failure).toBe("exit");
      expect(error.message).not.toContain(SECRET);
      expect(error.message).not.toContain(ID_A);
      expect(error.stderr).not.toContain(SECRET);
      expect(fake.stopCalls()).toBeGreaterThanOrEqual(1);
    },
  );

  it("rejects with failure spawn when git could not start", async () => {
    const fake = makeFakeGitLog(git);
    const failed = rejection(fake);
    await started();
    fake.exit({
      exitCode: null,
      startError: new GitCommandError("log", "spawn", `no ${SECRET}`),
    });
    const error = await failed;
    expect(error.failure).toBe("spawn");
    expect(error.message).not.toContain(SECRET);
  });

  it("rejects with failure spawn when starting git throws", async () => {
    const runner: GitRunner = {
      git,
      repoDir: process.cwd(),
      run: () => Promise.reject(new Error("unexpected run")),
      start: () => {
        throw new Error(SECRET);
      },
    };
    const error: unknown = await listHistoryCommits(runner, options()).catch(
      (e: unknown) => e,
    );
    if (!(error instanceof GitCommandError)) {
      throw new Error("Expected a GitCommandError");
    }
    expect(error.failure).toBe("spawn");
    expect(error.message).not.toContain(SECRET);
  });

  it("passes on a rev-parse failure other than not found", async () => {
    const runner: GitRunner = {
      git,
      repoDir: process.cwd(),
      run: () =>
        Promise.reject(
          new GitCommandError("rev-parse", "exit", "failed", { exitCode: 128 }),
        ),
      start: () => {
        throw new Error("git log must not start");
      },
    };
    await expect(
      listHistoryCommits(runner, {
        ...options(),
        sinceCommit: "b".repeat(40),
      }),
    ).rejects.toMatchObject({ command: "rev-parse", exitCode: 128 });
  });
});

describe("listHistoryCommits timeout and options", () => {
  let git: GitExecutable;

  beforeAll(async () => {
    git = await findGit();
  });

  it("stops git on timeout and answers only after git has exited", async () => {
    const fake = makeFakeGitLog(git, { stopDelayMs: 30 });
    const pending = listHistoryCommits(fake.runner, options({ timeoutMs: 20 }));
    const outcome = pending.then(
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
    const outcome = listHistoryCommits(fake.runner, options()).then(
      () => "resolved",
      (error: unknown) => error,
    );
    await started();
    fake.write(crafted("not a header\0"));
    const error = await outcome;
    fake.events.push("settled");
    expect(error).toBeInstanceOf(GitCommandError);
    expect(fake.events).toEqual(["stop", "exited", "settled"]);
  });

  it("rejects bad options before git starts", async () => {
    const runner: GitRunner = {
      git,
      repoDir: process.cwd(),
      run: () => Promise.reject(new Error("git must not run")),
      start: () => {
        throw new Error("git must not start");
      },
    };
    const good = "a".repeat(40);
    const bad: [string, object, RegExp][] = [
      ["short id", { prodCommit: "abc1234" }, /Not a full object ID/],
      ["upper case", { prodCommit: "A".repeat(40) }, /Not a full object ID/],
      ["a flag", { prodCommit: "--all" }, /Not a full object ID/],
      ["a name", { prodCommit: "HEAD" }, /Not a full object ID/],
      ["a trailing newline", { prodCommit: `${good}\n` }, /full object ID/],
      ["short since", { sinceCommit: "abc" }, /Not a full object ID/],
      ["upper since", { sinceCommit: "B".repeat(40) }, /Not a full object ID/],
      ["a range since", { sinceCommit: `${good}..${good}` }, /full object ID/],
      ["longer since", { sinceCommit: "b".repeat(64) }, /same length/],
      ["zero commits", { maxCommits: 0 }, /integer of 1 or more/],
      ["fractional commits", { maxCommits: 1.5 }, /integer of 1 or more/],
      ["not a number", { maxCommits: Number.NaN }, /integer of 1 or more/],
      ["zero timeout", { timeoutMs: 0 }, /integer of 1 or more/],
      ["fractional timeout", { timeoutMs: 2.5 }, /integer of 1 or more/],
    ];
    for (const [name, change, message] of bad) {
      await expect(
        listHistoryCommits(runner, { ...options(), ...change }),
        name,
      ).rejects.toThrow(message);
    }
  });
});

describe("listHistoryCommits time", () => {
  let git: GitExecutable;

  beforeAll(async () => {
    git = await findGit();
  });

  /** `count` commits of three docs each, as one buffer. */
  function longOutput(count: number): Buffer {
    const parts: string[] = [];
    for (let i = 0; i < count; i += 1) {
      const id = i.toString(16).padStart(40, "0");
      parts.push(header(id, 1_700_000_000 + i));
      parts.push(added(`docs/guide-${String(i)}/one.md`, true));
      parts.push(added(`docs/guide-${String(i)}/two.md`, false));
      parts.push(added(`images/pic-${String(i)}.png`, false));
    }
    return Buffer.from(parts.join(""));
  }

  /** The output cut into 16 KiB chunks, as a pipe delivers it. */
  function inChunks(output: Buffer): Buffer[] {
    const chunks: Buffer[] = [];
    for (let at = 0; at < output.length; at += 16 * 1024) {
      chunks.push(output.subarray(at, at + 16 * 1024));
    }
    return chunks;
  }

  function parseAll(count: number): () => () => unknown {
    return () => {
      const chunks = inChunks(longOutput(count));
      return () => {
        const parser = new HistoryLogParser(40, count, isMarkdown);
        for (const chunk of chunks) {
          if (!parser.feed(chunk)) {
            throw new Error("broken");
          }
        }
        if (!parser.end() || parser.commits.length !== count) {
          throw new Error("short");
        }
      };
    };
  }

  it("reads many commits and paths in linear time", { timeout: T }, () => {
    expectLinearTime({
      prepare: (size) => parseAll(size)(),
      probe: { size: 1500, limitMs: 200 },
      sizes: [500, 2000, 8000],
      smallLimitMs: 200,
      largeLimitMs: 1500,
      slack: 4,
      floorMs: 20,
    });
  });

  it("lists thousands of commits from a stream within a fixed time", async () => {
    const chunks = inChunks(longOutput(5000));
    // Alone this takes about 60 ms; the limit is far above that.
    await expectFasterThanAsync(
      async () => {
        const fake = makeFakeGitLog(git);
        const pending = listHistoryCommits(
          fake.runner,
          options({ maxCommits: 5000 }),
        );
        await started();
        for (const chunk of chunks) {
          fake.write(chunk);
        }
        fake.exit();
        const listing = await pending;
        expect(listing.kind === "listed" && listing.commits.length).toBe(5000);
        expect(listing.kind === "listed" && listing.reachedLimit).toBe(true);
      },
      3000,
      { label: "list 5000 commits" },
    );
  });
});
