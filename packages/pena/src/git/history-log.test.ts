import { cloneTestRepo, createTestRepo, type TestRepo } from "@tulis/testkit";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import {
  MAX_DOC_CHANGES_PER_COMMIT,
  type HistoryCommit,
  type HistoryListing,
} from "../history/history-model.js";
import { findGit, type GitExecutable } from "./find-git.js";
import { createGitRunner, type GitExit, type GitRunner } from "./git-runner.js";
import { makeFakeGitLog } from "../test-support/fake-git-log.js";
import { listHistoryCommits } from "./history-log.js";

const T = 30_000;

function at(day: number): number {
  return Date.UTC(2026, 0, 1 + day) / 1000;
}

const isMarkdown = (path: string): boolean => path.endsWith(".md");

describe("listHistoryCommits with real git", () => {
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

  async function head(repo: TestRepo): Promise<string> {
    return (await repo.git(["rev-parse", "HEAD"])).trim();
  }

  async function list(
    repo: TestRepo,
    options: { sinceCommit?: string; maxCommits?: number } = {},
  ): Promise<HistoryListing> {
    return await listHistoryCommits(createGitRunner(git, repo.dir), {
      prodCommit: await head(repo),
      isDoc: isMarkdown,
      maxCommits: 100,
      ...options,
    });
  }

  function commitsOf(listing: HistoryListing): readonly HistoryCommit[] {
    if (listing.kind !== "listed") {
      throw new Error("Expected a listing");
    }
    return listing.commits;
  }

  it(
    "lists commits newest first with ids, times, counts and doc changes",
    async () => {
      const repo = await newRepo();
      const c1 = await repo.commit({
        message: "one",
        files: { "a.md": "one\n", "b.md": "bee\n", "logo.png": "png" },
      });
      const c2 = await repo.commit({
        message: "two",
        files: { "a.md": "two\n", "notes.txt": "text" },
        remove: ["b.md"],
      });
      const listing = await list(repo);
      const commits = commitsOf(listing);
      expect(commits.map((c) => c.id)).toEqual([c2, c1]);
      expect(commits.map((c) => c.time)).toEqual([at(1), at(0)]);
      expect(commits.map((c) => c.filesChanged)).toEqual([3, 3]);
      expect(commits.map((c) => c.docsOverLimit)).toEqual([false, false]);

      const blob = async (commit: string, path: string): Promise<string> =>
        (await repo.git(["rev-parse", `${commit}:${path}`])).trim();
      const [newest, oldest] = commits;
      expect(newest?.docChanges).toEqual([
        {
          path: "a.md",
          kind: "modified",
          oldBlobId: await blob(c1, "a.md"),
          newBlobId: await blob(c2, "a.md"),
        },
        { path: "b.md", kind: "deleted", oldBlobId: await blob(c1, "b.md") },
      ]);
      // The first commit adds every file; the others only count as files.
      expect(oldest?.docChanges).toEqual([
        { path: "a.md", kind: "added", newBlobId: await blob(c1, "a.md") },
        { path: "b.md", kind: "added", newBlobId: await blob(c1, "b.md") },
      ]);
      expect(listing).toMatchObject({ reachedLimit: false });
    },
    T,
  );

  it(
    "lists an empty commit with no changes",
    async () => {
      const repo = await newRepo();
      const c1 = await repo.commit({ message: "one", files: { "a.md": "x" } });
      await repo.git(["commit", "--allow-empty", "-q", "-m", "empty"]);
      const c3 = await repo.commit({
        message: "three",
        files: { "a.md": "y" },
      });
      const commits = commitsOf(await list(repo));
      expect(commits).toHaveLength(3);
      expect(commits[0]?.id).toBe(c3);
      expect(commits[1]).toMatchObject({
        filesChanged: 0,
        docChanges: [],
        docsOverLimit: false,
      });
      expect(commits[2]?.id).toBe(c1);
    },
    T,
  );

  it(
    "ends with an empty commit",
    async () => {
      const repo = await newRepo();
      await repo.commit({ message: "one", files: { "a.md": "x" } });
      await repo.git(["commit", "--allow-empty", "-q", "-m", "empty"]);
      const commits = commitsOf(await list(repo));
      expect(commits.map((c) => c.filesChanged)).toEqual([0, 1]);
    },
    T,
  );

  it(
    "leaves a merge commit out and lists the merged branch commit once",
    async () => {
      const repo = await newRepo();
      await repo.commit({ message: "base", files: { "a.md": "base" } });
      await repo.createBranch("feature");
      await repo.checkout("feature");
      const onBranch = await repo.commit({
        message: "branch",
        files: { "b.md": "branch" },
      });
      await repo.checkout("main");
      const onMain = await repo.commit({
        message: "main",
        files: { "c.md": "main" },
      });
      await repo.git(["merge", "--no-ff", "-q", "-m", "merge", "feature"]);
      const merge = await head(repo);
      const ids = commitsOf(await list(repo)).map((c) => c.id);
      expect(ids).not.toContain(merge);
      expect(ids.filter((id) => id === onBranch)).toHaveLength(1);
      expect(ids).toContain(onMain);
      expect(ids).toHaveLength(3);
    },
    T,
  );

  it(
    "lists only the commits after sinceCommit",
    async () => {
      const repo = await newRepo();
      await repo.commit({ message: "one", files: { "a.md": "1" } });
      const c2 = await repo.commit({ message: "two", files: { "a.md": "2" } });
      const c3 = await repo.commit({
        message: "three",
        files: { "a.md": "3" },
      });
      const c4 = await repo.commit({ message: "four", files: { "a.md": "4" } });
      const listing = await list(repo, { sinceCommit: c2 });
      expect(commitsOf(listing).map((c) => c.id)).toEqual([c4, c3]);
    },
    T,
  );

  it(
    "gives an empty list when sinceCommit is the prod commit, without running git",
    async () => {
      const id = "a".repeat(40);
      const never: GitRunner = {
        git: await findGit(),
        repoDir: process.cwd(),
        run: () => Promise.reject(new Error("git must not run")),
        start: () => {
          throw new Error("git must not run");
        },
      };
      expect(
        await listHistoryCommits(never, {
          prodCommit: id,
          sinceCommit: id,
          isDoc: isMarkdown,
          maxCommits: 10,
        }),
      ).toEqual({ kind: "listed", commits: [], reachedLimit: false });
    },
    T,
  );

  it(
    "answers since-missing for a well-formed ID that is not in the repo",
    async () => {
      const repo = await newRepo();
      await repo.commit({ message: "one", files: { "a.md": "1" } });
      expect(await list(repo, { sinceCommit: "b".repeat(40) })).toEqual({
        kind: "since-missing",
      });
    },
    T,
  );

  it(
    "sets reachedLimit only when exactly maxCommits commits were read",
    async () => {
      const repo = await newRepo();
      await repo.commit({ message: "one", files: { "a.md": "1" } });
      await repo.commit({ message: "two", files: { "a.md": "2" } });
      await repo.commit({ message: "three", files: { "a.md": "3" } });
      const reached = async (maxCommits: number): Promise<unknown> => {
        const listing = await list(repo, { maxCommits });
        return listing.kind === "listed" ? listing.reachedLimit : undefined;
      };
      expect(await reached(2)).toBe(true);
      expect(await reached(3)).toBe(true);
      expect(await reached(4)).toBe(false);
      expect(commitsOf(await list(repo, { maxCommits: 2 }))).toHaveLength(2);
    },
    T,
  );

  it(
    "lists only the commits in a shallow clone, with no error",
    async () => {
      const source = await newRepo();
      await source.commit({ message: "one", files: { "a.md": "1" } });
      await source.commit({ message: "two", files: { "a.md": "2" } });
      const c3 = await source.commit({
        message: "three",
        files: { "b.md": "3" },
      });
      const clone = await cloneTestRepo(source, { depth: 2 });
      repos.push(clone);
      const commits = commitsOf(await list(clone));
      expect(commits).toHaveLength(2);
      expect(commits[0]?.id).toBe(c3);
      // The oldest commit in the clone shows every file as added.
      expect(commits[1]?.docChanges.map((c) => c.kind)).toEqual(["added"]);
    },
    T,
  );
});

interface FakeRun {
  readonly runner: GitRunner;
  readonly startedArgs: () => readonly (readonly string[])[];
}

/** A stand-in runner whose log output is `chunks`, followed by the end of the stream and the exit. */
function fakeLog(
  git: GitExecutable,
  chunks: readonly Buffer[],
  exit: Partial<GitExit> = {},
): FakeRun {
  const fake = makeFakeGitLog(git, {
    onStart: (started) => {
      for (const chunk of chunks) {
        started.write(chunk);
      }
      started.exit(exit);
    },
  });
  return { runner: fake.runner, startedArgs: fake.startedArgs };
}

const ZERO = "0".repeat(40);
const OLD = "1".repeat(40);
const NEW = "2".repeat(40);
const ID_A = "a".repeat(40);

function header(id: string, time: number): string {
  return `${id} ${String(time)}\0`;
}

function addedRecord(path: string, first: boolean): string {
  return `${first ? "\n" : ""}:000000 100644 ${ZERO} ${NEW} A\0${path}\0`;
}

function crafted(...entries: string[]): Buffer {
  return Buffer.from(entries.join(""));
}

describe("listHistoryCommits with output that was let go", () => {
  it("rejects, although what arrived reads well", async () => {
    // What start() reports then: no exit code.
    const fake = fakeLog(
      await findGit(),
      [crafted(header(ID_A, 1000), addedRecord("a.md", true))],
      { exitCode: null },
    );
    await expect(
      listHistoryCommits(fake.runner, {
        prodCommit: ID_A,
        isDoc: isMarkdown,
        maxCommits: 7,
      }),
    ).rejects.toMatchObject({
      name: "GitCommandError",
      message: "Reading the history failed.",
    });
  });
});

describe("listHistoryCommits with crafted output", () => {
  let git: GitExecutable;

  beforeAll(async () => {
    git = await findGit();
  });

  it("runs git log with the exact flags and the revision range", async () => {
    const since = "c".repeat(40);
    const fake = fakeLog(git, []);
    // The check of the since commit runs first, so give it an answer.
    const runner: GitRunner = {
      ...fake.runner,
      run: () => Promise.resolve(`${since}\n`),
    };
    await listHistoryCommits(runner, {
      prodCommit: ID_A,
      sinceCommit: since,
      isDoc: isMarkdown,
      maxCommits: 7,
    });
    expect(fake.startedArgs()).toEqual([
      [
        "--no-merges",
        "--no-renames",
        "--no-color",
        "--raw",
        "--no-abbrev",
        "-z",
        "--format=%H %ct",
        "--max-count=7",
        `${since}..${ID_A}`,
      ],
    ]);
  });

  it("uses the prod commit alone as the revision with no since commit", async () => {
    const fake = fakeLog(git, []);
    await listHistoryCommits(fake.runner, {
      prodCommit: ID_A,
      isDoc: isMarkdown,
      maxCommits: 7,
    });
    expect(fake.startedArgs()[0]?.at(-1)).toBe(ID_A);
  });

  it("drops the doc list and sets docsOverLimit past the limit", async () => {
    const entries = [header(ID_A, 5)];
    for (let i = 0; i <= MAX_DOC_CHANGES_PER_COMMIT; i += 1) {
      entries.push(addedRecord(`doc-${String(i)}.md`, i === 0));
    }
    const fake = fakeLog(git, [crafted(...entries)]);
    const listing = await listHistoryCommits(fake.runner, {
      prodCommit: ID_A,
      isDoc: isMarkdown,
      maxCommits: 5,
    });
    expect(listing).toEqual({
      kind: "listed",
      commits: [
        {
          id: ID_A,
          time: 5,
          filesChanged: MAX_DOC_CHANGES_PER_COMMIT + 1,
          docChanges: [],
          docsOverLimit: true,
        },
      ],
      reachedLimit: false,
    });
  });

  it("keeps exactly the limit of doc changes", async () => {
    const entries = [header(ID_A, 5)];
    for (let i = 0; i < MAX_DOC_CHANGES_PER_COMMIT; i += 1) {
      entries.push(addedRecord(`doc-${String(i)}.md`, i === 0));
    }
    const fake = fakeLog(git, [crafted(...entries)]);
    const listing = await listHistoryCommits(fake.runner, {
      prodCommit: ID_A,
      isDoc: isMarkdown,
      maxCommits: 5,
    });
    const commit = listing.kind === "listed" ? listing.commits[0] : undefined;
    expect(commit?.docChanges).toHaveLength(MAX_DOC_CHANGES_PER_COMMIT);
    expect(commit?.docsOverLimit).toBe(false);
  });

  it("does not count non-doc files toward the doc limit", async () => {
    const entries = [header(ID_A, 5)];
    for (let i = 0; i <= MAX_DOC_CHANGES_PER_COMMIT; i += 1) {
      entries.push(addedRecord(`image-${String(i)}.png`, i === 0));
    }
    const fake = fakeLog(git, [crafted(...entries)]);
    const listing = await listHistoryCommits(fake.runner, {
      prodCommit: ID_A,
      isDoc: isMarkdown,
      maxCommits: 5,
    });
    const commit = listing.kind === "listed" ? listing.commits[0] : undefined;
    expect(commit).toMatchObject({
      filesChanged: MAX_DOC_CHANGES_PER_COMMIT + 1,
      docChanges: [],
      docsOverLimit: false,
    });
  });

  it("gives the same answer when the output arrives one byte at a time", async () => {
    const output = crafted(
      header(ID_A, 9),
      addedRecord("a.md", true),
      `:100644 100644 ${OLD} ${NEW} M\0café 日本.md\0`,
      header("b".repeat(40), 8),
      header("c".repeat(40), 7),
      `\n:100644 000000 ${OLD} ${ZERO} D\0old.md\0`,
    );
    const options = { prodCommit: ID_A, isDoc: isMarkdown, maxCommits: 10 };
    const whole = await listHistoryCommits(
      fakeLog(git, [output]).runner,
      options,
    );
    const bytes = [...output].map((byte) => Buffer.from([byte]));
    const single = await listHistoryCommits(
      fakeLog(git, bytes).runner,
      options,
    );
    expect(single).toEqual(whole);
    expect(whole.kind === "listed" && whole.commits).toHaveLength(3);
    expect(whole.kind === "listed" && whole.commits[0]?.filesChanged).toBe(2);
  });
});
