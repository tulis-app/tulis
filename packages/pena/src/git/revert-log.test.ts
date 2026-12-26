import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createTestRepo, type TestRepo } from "@tulis/testkit";
import { PassThrough } from "node:stream";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import {
  MAX_REVERTED_IDS,
  type RevertCommit,
} from "../history/history-model.js";
import { findGit, type GitExecutable } from "./find-git.js";
import {
  createGitRunner,
  GitCommandError,
  type GitRunner,
} from "./git-runner.js";
import { MAX_TOKEN_BYTES } from "./nul-tokens.js";
import { findRevertedIds, listRevertCommits } from "./revert-log.js";

const T = 30_000;
const ID_A = "a".repeat(40);
const ID_B = "b".repeat(40);
const ID_C = "c".repeat(40);

describe("findRevertedIds", () => {
  it("reads IDs in order without repeats", () => {
    const message = `Title\n\nThis reverts commit ${ID_A}.\nThis reverts commit ${ID_B}.\nThis reverts commit ${ID_A}.\n`;
    expect(findRevertedIds(message, 40, false)).toEqual([ID_A, ID_B]);
  });

  it("reads an ID at the end of a line, and one before a space", () => {
    expect(findRevertedIds(`This reverts commit ${ID_A}`, 40, false)).toEqual([
      ID_A,
    ]);
    expect(
      findRevertedIds(`This reverts commit ${ID_A} today`, 40, false),
    ).toEqual([ID_A]);
  });

  it("ignores IDs of the wrong length or case", () => {
    const longer = `${ID_A}a`;
    expect(findRevertedIds(`This reverts commit ${longer}`, 40, false)).toEqual(
      [],
    );
    expect(
      findRevertedIds(`This reverts commit ${"a".repeat(39)}`, 40, false),
    ).toEqual([]);
    expect(
      findRevertedIds(`This reverts commit ${"A".repeat(40)}`, 40, false),
    ).toEqual([]);
    expect(findRevertedIds(`This reverts commit ${ID_A}`, 64, false)).toEqual(
      [],
    );
  });

  it("ignores an indented line", () => {
    expect(
      findRevertedIds(`  This reverts commit ${ID_A}.`, 40, false),
    ).toEqual([]);
  });

  it("drops the last line when the message was cut", () => {
    const message = `This reverts commit ${ID_A}\nThis reverts commit ${ID_B}`;
    expect(findRevertedIds(message, 40, true)).toEqual([ID_A]);
    expect(findRevertedIds(message, 40, false)).toEqual([ID_A, ID_B]);
  });

  it("keeps at most MAX_REVERTED_IDS", () => {
    const ids = Array.from({ length: MAX_REVERTED_IDS + 5 }, (_, index) =>
      String(index).padStart(2, "0").repeat(20),
    );
    const message = ids.map((id) => `This reverts commit ${id}.`).join("\n");
    expect(findRevertedIds(message, 40, false)).toEqual(
      ids.slice(0, MAX_REVERTED_IDS),
    );
  });
});

describe("listRevertCommits with output that was let go", () => {
  it("rejects, although what arrived reads well", async () => {
    const stdout = new PassThrough();
    const runner: GitRunner = {
      ...createGitRunner(await findGit(), process.cwd()),
      start: () => {
        stdout.write(`${ID_A}\0Revert "x"\n\0`);
        stdout.end();
        return {
          stdin: new PassThrough(),
          stdout,
          // What start() reports then: no exit code.
          exited: Promise.resolve({
            exitCode: null,
            signal: null,
            stderr: "",
          }),
          stop: () => undefined,
        };
      },
    };
    await expect(
      listRevertCommits(runner, { prodCommit: ID_B, maxCommits: 7 }),
    ).rejects.toMatchObject({
      name: "GitCommandError",
      message: "Reading the history failed.",
    });
  });
});

describe("listRevertCommits with real git", () => {
  let git: GitExecutable;
  let repos: TestRepo[] = [];
  let scratch: string[] = [];

  beforeAll(async () => {
    git = await findGit();
  });

  afterEach(() => {
    for (const repo of repos) {
      repo.cleanup();
    }
    repos = [];
    for (const dir of scratch) {
      rmSync(dir, { recursive: true, force: true });
    }
    scratch = [];
  });

  async function newRepo(): Promise<TestRepo> {
    const repo = await createTestRepo({ branch: "main" });
    repos.push(repo);
    return repo;
  }

  async function head(repo: TestRepo): Promise<string> {
    return (await repo.git(["rev-parse", "HEAD"])).trim();
  }

  /** Makes an empty commit with exactly this message. */
  async function empty(repo: TestRepo, message: string): Promise<string> {
    const dir = mkdtempSync(join(tmpdir(), "tulis-message-"));
    scratch.push(dir);
    const file = join(dir, "message.txt");
    writeFileSync(file, message);
    await repo.git([
      "commit",
      "-q",
      "--allow-empty",
      "--cleanup=verbatim",
      "-F",
      file,
    ]);
    return await head(repo);
  }

  async function list(
    repo: TestRepo,
    options: {
      sinceCommit?: string;
      maxCommits?: number;
      notBefore?: number;
    } = {},
  ): Promise<readonly RevertCommit[]> {
    return await listRevertCommits(createGitRunner(git, repo.dir), {
      prodCommit: await head(repo),
      maxCommits: 100,
      ...options,
    });
  }

  it(
    "finds a git revert and the commit it undoes",
    async () => {
      const repo = await newRepo();
      const first = await repo.commit({
        message: "one",
        files: { "a.md": "1" },
      });
      const second = await repo.commit({
        message: "two",
        files: { "a.md": "2" },
      });
      await repo.git(["revert", "--no-edit", second]);
      const reverts = await list(repo);
      expect(reverts).toEqual([
        { id: await head(repo), revertedIds: [second] },
      ]);
      expect(reverts.map((r) => r.id)).not.toContain(first);
    },
    T,
  );

  it(
    "lists a hand-written title with no reverts line as an empty list",
    async () => {
      const repo = await newRepo();
      await repo.commit({ message: "one", files: { "a.md": "1" } });
      const id = await empty(repo, 'Revert "Fix wording"\n');
      expect(await list(repo)).toEqual([{ id, revertedIds: [] }]);
    },
    T,
  );

  it(
    "reads a squashed message: three lines, one repeated, gives two IDs",
    async () => {
      const repo = await newRepo();
      await repo.commit({ message: "one", files: { "a.md": "1" } });
      const id = await empty(
        repo,
        `Undo some work\n\nThis reverts commit ${ID_A}.\nThis reverts commit ${ID_B}.\nThis reverts commit ${ID_A}.\n`,
      );
      expect(await list(repo)).toEqual([{ id, revertedIds: [ID_A, ID_B] }]);
    },
    T,
  );

  it(
    "keeps the first MAX_REVERTED_IDS of a longer list",
    async () => {
      const repo = await newRepo();
      await repo.commit({ message: "one", files: { "a.md": "1" } });
      const ids = Array.from({ length: MAX_REVERTED_IDS + 3 }, (_, index) =>
        String(index + 10).repeat(20),
      );
      const id = await empty(
        repo,
        `Undo\n\n${ids.map((x) => `This reverts commit ${x}.`).join("\n")}\n`,
      );
      expect(await list(repo)).toEqual([
        { id, revertedIds: ids.slice(0, MAX_REVERTED_IDS) },
      ]);
    },
    T,
  );

  it(
    "does not list messages that only look like reverts",
    async () => {
      const repo = await newRepo();
      await repo.commit({ message: "one", files: { "a.md": "1" } });
      await empty(
        repo,
        `Mention\n\nPlease note This reverts commit ${ID_A}.\n`,
      );
      await empty(repo, "Tidy\n\nThis reverts commit abc1234.\n");
      await empty(repo, `Wrong length\n\nThis reverts commit ${ID_A}0.\n`);
      await empty(repo, "Revert the change\n");
      await empty(repo, "Revert without quote\n");
      await empty(repo, 'Plain title\n\nRevert "Something"\n');
      expect(await list(repo)).toEqual([]);
    },
    T,
  );

  it(
    "reads a reverts line in the first paragraph of the message",
    async () => {
      const repo = await newRepo();
      await repo.commit({ message: "one", files: { "a.md": "1" } });
      const id = await empty(repo, `Undo\nThis reverts commit ${ID_C}.\n`);
      expect(await list(repo)).toEqual([{ id, revertedIds: [ID_C] }]);
    },
    T,
  );

  it(
    "limits the range with sinceCommit and lists newest first",
    async () => {
      const repo = await newRepo();
      await repo.commit({ message: "one", files: { "a.md": "1" } });
      const old = await empty(repo, 'Revert "old"\n');
      const since = await empty(repo, "marker\n");
      const mid = await empty(repo, 'Revert "mid"\n');
      const last = await empty(repo, 'Revert "last"\n');
      expect((await list(repo)).map((r) => r.id)).toEqual([last, mid, old]);
      expect(
        (await list(repo, { sinceCommit: since })).map((r) => r.id),
      ).toEqual([last, mid]);
      expect(await list(repo, { sinceCommit: last })).toEqual([]);
      expect((await list(repo, { maxCommits: 1 })).map((r) => r.id)).toEqual([
        last,
      ]);
    },
    T,
  );

  it(
    "never lists a merge commit",
    async () => {
      const repo = await newRepo();
      await repo.commit({ message: "one", files: { "a.md": "1" } });
      await repo.git(["checkout", "-q", "-b", "side"]);
      await repo.commit({ message: "side work", files: { "b.md": "b" } });
      await repo.git(["checkout", "-q", "main"]);
      await repo.commit({ message: "main work", files: { "c.md": "c" } });
      await repo.git([
        "merge",
        "--no-ff",
        "-q",
        "-m",
        `Revert "side"\n\nThis reverts commit ${ID_A}.`,
        "side",
      ]);
      expect(await repo.git(["rev-list", "--merges", "HEAD"])).not.toBe("");
      expect(await list(repo)).toEqual([]);
    },
    T,
  );

  it(
    "reads a long message up to the limit and still reads the next commit",
    async () => {
      const repo = await newRepo();
      await repo.commit({ message: "one", files: { "a.md": "1" } });
      const before = await empty(repo, 'Revert "before"\n');
      const filler = "x".repeat(79);
      const lines = Array.from(
        { length: Math.ceil((MAX_TOKEN_BYTES * 2) / 80) },
        () => filler,
      );
      const long = await empty(
        repo,
        `Big change\n\nThis reverts commit ${ID_B}.\n${lines.join("\n")}\n`,
      );
      const after = await empty(repo, `Undo\n\nThis reverts commit ${ID_C}.\n`);
      expect(await list(repo)).toEqual([
        { id: after, revertedIds: [ID_C] },
        { id: long, revertedIds: [ID_B] },
        { id: before, revertedIds: [] },
      ]);
    },
    T,
  );

  it(
    "does not list a long message whose only reverts line is past the limit",
    async () => {
      const repo = await newRepo();
      await repo.commit({ message: "one", files: { "a.md": "1" } });
      const filler = "x".repeat(79);
      const lines = Array.from(
        { length: Math.ceil((MAX_TOKEN_BYTES * 2) / 80) },
        () => filler,
      );
      await empty(
        repo,
        `Big change\n\n${lines.join("\n")}\nThis reverts commit ${ID_B}.\n`,
      );
      const after = await empty(repo, 'Revert "next"\n');
      expect(await list(repo)).toEqual([{ id: after, revertedIds: [] }]);
    },
    T,
  );

  it(
    "keeps a long message with a revert title and no readable IDs",
    async () => {
      const repo = await newRepo();
      await repo.commit({ message: "one", files: { "a.md": "1" } });
      const filler = "x".repeat(79);
      const lines = Array.from(
        { length: Math.ceil((MAX_TOKEN_BYTES * 2) / 80) },
        () => filler,
      );
      const long = await empty(
        repo,
        `Revert "big"\n\n${lines.join("\n")}\nThis reverts commit ${ID_B}.\n`,
      );
      expect(await list(repo)).toEqual([{ id: long, revertedIds: [] }]);
    },
    T,
  );

  it(
    "searches only commits newer than notBefore",
    async () => {
      const repo = await newRepo();
      await repo.commit({ message: "one", files: { "a.md": "1" } });
      const old = await repo.commit({
        message: 'Revert "old"',
        files: { "o.md": "o" },
        date: new Date(1_000_000_000_000),
      });
      const recent = await repo.commit({
        message: 'Revert "new"',
        files: { "n.md": "n" },
        date: new Date(1_700_000_000_000),
      });
      expect((await list(repo)).map((r) => r.id)).toEqual([recent, old]);
      expect(
        (await list(repo, { notBefore: 1_500_000_000 })).map((r) => r.id),
      ).toEqual([recent]);
      expect(
        (await list(repo, { notBefore: 1_000_000_000 })).map((r) => r.id),
      ).toEqual([recent, old]);
    },
    T,
  );

  it("rejects bad options before git starts", async () => {
    const runner = createGitRunner(git, process.cwd());
    const run = async (extra: object): Promise<unknown> =>
      await listRevertCommits(runner, {
        prodCommit: ID_A,
        maxCommits: 10,
        ...extra,
      }).then(
        () => undefined,
        (error: unknown) => error,
      );
    // A GitCommandError means git started: the check came too late.
    const rejects = async (extra: object): Promise<void> => {
      const error = await run(extra);
      expect(error).toBeInstanceOf(Error);
      expect(error).not.toBeInstanceOf(GitCommandError);
    };
    await rejects({ prodCommit: "main" });
    await rejects({ sinceCommit: "b".repeat(64) });
    await rejects({ sinceCommit: "zz" });
    await rejects({ maxCommits: 0 });
    await rejects({ maxCommits: 1.5 });
    await rejects({ timeoutMs: 0 });
    await rejects({ notBefore: -1 });
    await rejects({ notBefore: 1.5 });
    await rejects({ notBefore: Number.NaN });
    await rejects({ notBefore: 2 ** 53 });
  });

  it("answers an empty list for sinceCommit equal to prodCommit", async () => {
    const runner = createGitRunner(git, process.cwd());
    expect(
      await listRevertCommits(runner, {
        prodCommit: ID_A,
        sinceCommit: ID_A,
        maxCommits: 5,
      }),
    ).toEqual([]);
  });
});
