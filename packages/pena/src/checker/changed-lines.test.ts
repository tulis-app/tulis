import { cloneTestRepo, createTestRepo, type TestRepo } from "@tulis/testkit";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { findGit, type GitExecutable } from "../git/find-git.js";
import { createGitRunner } from "../git/git-runner.js";
import { changedLineNumbers, findChangedLines } from "./changed-lines.js";

const T = 30_000;
const BOM = String.fromCodePoint(0xfeff);

function lines(baseText: string, pageText: string): number[] | undefined {
  const result = changedLineNumbers(baseText, pageText);
  return result === undefined ? undefined : [...result].sort((a, b) => a - b);
}

describe("changedLineNumbers", () => {
  it("gives an empty set for identical texts", () => {
    expect(lines("a\nb\nc\n", "a\nb\nc\n")).toEqual([]);
  });

  it("gives the one edited line", () => {
    expect(lines("a\nb\nc\n", "a\nB\nc\n")).toEqual([2]);
  });

  it("gives only the inserted lines", () => {
    expect(lines("a\nd\n", "a\nb\nc\nd\n")).toEqual([2, 3]);
    expect(lines("a\n", "x\na\n")).toEqual([1]);
    expect(lines("a\n", "a\nx\ny\n")).toEqual([2, 3]);
  });

  it("gives nothing for a pure deletion", () => {
    expect(lines("a\nb\nc\n", "a\nc\n")).toEqual([]);
  });

  it("gives the edited line next to a deletion", () => {
    expect(lines("a\nb\nc\nd\n", "a\nC\nd\n")).toEqual([2]);
  });

  it("gives nothing for a CRLF page against an LF base", () => {
    expect(lines("a\nb\nc\n", "a\r\nb\r\nc\r\n")).toEqual([]);
  });

  it("gives the edited line for a CRLF page with one edit", () => {
    expect(lines("a\nb\nc\n", "a\r\nB\r\nc\r\n")).toEqual([2]);
  });

  it("ignores a BOM on one side only", () => {
    expect(lines("a\nb\n", BOM + "a\nb\n")).toEqual([]);
    expect(lines(BOM + "a\nb\n", "a\nb\n")).toEqual([]);
  });

  it("numbers lines without the BOM", () => {
    expect(lines("a\nb\n", BOM + "a\nB\n")).toEqual([2]);
  });

  it("gives nothing when only the final newline is added or removed", () => {
    expect(lines("a\nb", "a\nb\n")).toEqual([]);
    expect(lines("a\nb\n", "a\nb")).toEqual([]);
  });

  it("marks only the new line when a line is added after an unterminated one", () => {
    expect(lines("a", "a\nb")).toEqual([2]);
  });

  it("marks every line when the base is empty", () => {
    expect(lines("", "a\nb\nc\n")).toEqual([1, 2, 3]);
  });

  it("gives nothing for an empty page", () => {
    expect(lines("a\nb\n", "")).toEqual([]);
    expect(lines("", "")).toEqual([]);
  });

  it("does not treat a lone CR as a line break", () => {
    // Observation.line counts only LF, so "a\rb" is one line.
    expect(lines("a\rb\nc\n", "a\rb\nX\n")).toEqual([2]);
    expect(lines("a\rb\nc\n", "a\rB\nc\n")).toEqual([1]);
  });

  it("finds realistic edits spread over a page", () => {
    const page = Array.from(
      { length: 300 },
      (_, i) => `Line ${String(i)} here`,
    );
    const edited = page.map((line, i) => (i % 6 === 0 ? `${line} EDIT` : line));
    const expected = page.flatMap((_, i) => (i % 6 === 0 ? [i + 1] : []));
    expect(expected).toHaveLength(50);
    expect(lines(page.join("\n") + "\n", edited.join("\n") + "\n")).toEqual(
      expected,
    );
  });

  it("gives undefined when the texts differ in too many places", () => {
    const base = "a\n".repeat(2000);
    const page = "b\n".repeat(2000);
    expect(changedLineNumbers(base, page)).toBeUndefined();
  });
});

const PAGE = "one\ntwo\nthree\nfour\nfive\n";
const MAX = 1_000_000;

describe("findChangedLines", () => {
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
    config?: Readonly<Record<string, string>>,
  ): Promise<TestRepo> {
    const repo = await createTestRepo(config === undefined ? {} : { config });
    repos.push(repo);
    return repo;
  }

  async function find(
    repo: TestRepo,
    prodCommit: string,
    path: string,
    text: string,
    maxFileSize = MAX,
    base?: string,
  ) {
    return findChangedLines({
      ...(base === undefined ? {} : { base }),
      runner: createGitRunner(git, repo.dir),
      prodCommit,
      path,
      text,
      maxFileSize,
    });
  }

  it(
    "gives the line a branch edited",
    async () => {
      const repo = await newRepo();
      const prod = await repo.commit({
        message: "base",
        files: { "docs/page.md": PAGE },
      });
      await repo.git(["checkout", "-q", "-b", "feature"]);
      const edited = "one\nTWO\nthree\nfour\nfive\n";
      await repo.commit({ message: "edit", files: { "docs/page.md": edited } });
      expect(await find(repo, prod, "docs/page.md", edited)).toEqual({
        kind: "changed",
        base: prod,
        lines: new Set([2]),
      });
    },
    T,
  );

  it(
    "does not blame the writer for edits prod made after the branch point",
    async () => {
      const repo = await newRepo();
      const start = await repo.commit({
        message: "base",
        files: { "page.md": PAGE },
      });
      await repo.git(["checkout", "-q", "-b", "feature"]);
      const mine = "one\ntwo\nthree\nfour\nFIVE\n";
      await repo.commit({ message: "mine", files: { "page.md": mine } });
      await repo.git(["checkout", "-q", "main"]);
      const prod = await repo.commit({
        message: "prod moves on",
        files: { "page.md": "ONE\ntwo\nthree\nFOUR\nfive\n" },
      });
      await repo.git(["checkout", "-q", "feature"]);
      expect(await find(repo, prod, "page.md", mine)).toEqual({
        kind: "changed",
        base: start,
        lines: new Set([5]),
      });
    },
    T,
  );

  it(
    "gives new-file for a page added on the branch",
    async () => {
      const repo = await newRepo();
      const prod = await repo.commit({
        message: "base",
        files: { "other.md": "x\n" },
      });
      await repo.git(["checkout", "-q", "-b", "feature"]);
      await repo.commit({ message: "add", files: { "new.md": PAGE } });
      expect(await find(repo, prod, "new.md", PAGE)).toEqual({
        kind: "new-file",
        base: prod,
      });
    },
    T,
  );

  it(
    "gives new-file for a renamed page",
    async () => {
      const repo = await newRepo();
      const prod = await repo.commit({
        message: "base",
        files: { "old.md": PAGE },
      });
      await repo.git(["checkout", "-q", "-b", "feature"]);
      await repo.commit({
        message: "rename",
        files: { "renamed.md": PAGE },
        remove: ["old.md"],
      });
      expect(await find(repo, prod, "renamed.md", PAGE)).toEqual({
        kind: "new-file",
        base: prod,
      });
    },
    T,
  );

  it(
    "gives no-merge-base for a branch with no common history",
    async () => {
      const repo = await newRepo();
      const prod = await repo.commit({
        message: "base",
        files: { "page.md": PAGE },
      });
      await repo.git(["checkout", "-q", "--orphan", "unrelated"]);
      await repo.commit({ message: "root", files: { "page.md": PAGE } });
      expect(await find(repo, prod, "page.md", PAGE)).toEqual({
        kind: "whole-file",
        reason: "no-merge-base",
      });
    },
    T,
  );

  it(
    "gives no-head when HEAD has no commit",
    async () => {
      const repo = await newRepo();
      expect(await find(repo, "a".repeat(40), "page.md", PAGE)).toEqual({
        kind: "whole-file",
        reason: "no-head",
      });
    },
    T,
  );

  it(
    "gives base-not-a-file when the page is a symlink at the base",
    async () => {
      const repo = await newRepo();
      await repo.commit({ message: "one", files: { "x.md": "x\n" } });
      const blobId = (await repo.git(["rev-parse", "HEAD:x.md"])).trim();
      await repo.git([
        "update-index",
        "--add",
        "--cacheinfo",
        `120000,${blobId},page.md`,
      ]);
      await repo.git(["commit", "-q", "-m", "link"]);
      const prod = (await repo.git(["rev-parse", "HEAD"])).trim();
      expect(await find(repo, prod, "page.md", PAGE)).toEqual({
        kind: "whole-file",
        reason: "base-not-a-file",
      });
    },
    T,
  );

  it(
    "gives base-too-large when the base copy is over maxFileSize",
    async () => {
      const repo = await newRepo();
      const prod = await repo.commit({
        message: "base",
        files: { "page.md": "x".repeat(100) + "\n" },
      });
      expect(await find(repo, prod, "page.md", PAGE, 50)).toEqual({
        kind: "whole-file",
        reason: "base-too-large",
      });
      expect((await find(repo, prod, "page.md", PAGE, 101)).kind).toBe(
        "changed",
      );
    },
    T,
  );

  it(
    "gives base-missing-object when a partial clone lacks the base blob",
    async () => {
      const source = await newRepo();
      const old = await source.commit({
        message: "one",
        files: { "page.md": PAGE },
      });
      await source.commit({
        message: "two",
        files: { "page.md": "one\nTWO\nthree\nfour\nfive\n" },
      });
      const clone = await cloneTestRepo(source, { partial: true });
      repos.push(clone);
      expect(await find(clone, old, "page.md", PAGE)).toEqual({
        kind: "whole-file",
        reason: "base-missing-object",
      });
    },
    T,
  );

  it(
    "gives too-many-changes when the page is a different file",
    async () => {
      const repo = await newRepo();
      const prod = await repo.commit({
        message: "base",
        files: { "page.md": "a\n".repeat(2000) },
      });
      expect(await find(repo, prod, "page.md", "b\n".repeat(2000))).toEqual({
        kind: "whole-file",
        reason: "too-many-changes",
      });
    },
    T,
  );

  describe("with core.autocrlf", () => {
    async function crlfRepo(): Promise<{ repo: TestRepo; prod: string }> {
      const repo = await newRepo({ "core.autocrlf": "true" });
      const prod = await repo.commit({
        message: "base",
        files: { "page.md": PAGE },
      });
      // Check the file out again so the working tree copy gets CRLF.
      repo.writeFile("page.md", "junk\n");
      await repo.git(["checkout", "--", "page.md"]);
      return { repo, prod };
    }

    it(
      "gives an empty set for an unedited CRLF working file",
      async () => {
        const { repo, prod } = await crlfRepo();
        const text = repo.readFile("page.md").toString("utf8");
        expect(text).toContain("\r\n");
        expect(await find(repo, prod, "page.md", text)).toEqual({
          kind: "changed",
          base: prod,
          lines: new Set(),
        });
      },
      T,
    );

    it(
      "gives the one edited line of a CRLF working file",
      async () => {
        const { repo, prod } = await crlfRepo();
        const text = repo
          .readFile("page.md")
          .toString("utf8")
          .replace("three", "THREE");
        expect(text).toContain("\r\n");
        expect(await find(repo, prod, "page.md", text)).toEqual({
          kind: "changed",
          base: prod,
          lines: new Set([3]),
        });
      },
      T,
    );
  });

  it(
    "works for a page whose name starts with a dash",
    async () => {
      const repo = await newRepo();
      const prod = await repo.commit({
        message: "base",
        files: { "-page.md": PAGE },
      });
      const edited = "one\ntwo\nthree\nfour\nFIVE\n";
      expect(await find(repo, prod, "-page.md", edited)).toEqual({
        kind: "changed",
        base: prod,
        lines: new Set([5]),
      });
    },
    T,
  );

  it(
    "compares with the merge base of HEAD and the given base, not prod",
    async () => {
      const repo = await newRepo();
      const start = await repo.commit({
        message: "base",
        files: { "page.md": PAGE },
      });
      const first = "one\nTWO\nthree\nfour\nfive\n";
      const second = "one\nTWO\nthree\nfour\nFIVE\n";
      await repo.git(["checkout", "-q", "-b", "feature"]);
      const older = await repo.commit({
        message: "first",
        files: { "page.md": first },
      });
      await repo.commit({ message: "second", files: { "page.md": second } });
      expect(await find(repo, start, "page.md", second, MAX, older)).toEqual({
        kind: "changed",
        base: older,
        lines: new Set([5]),
      });
      await repo.git(["checkout", "-q", "main"]);
      const tip = await repo.commit({
        message: "prod moves on",
        files: { "page.md": "ONE\ntwo\nthree\nfour\nfive\n" },
      });
      await repo.git(["checkout", "-q", "feature"]);
      expect(await find(repo, tip, "page.md", second, MAX, tip)).toEqual({
        kind: "changed",
        base: start,
        lines: new Set([2, 5]),
      });
    },
    T,
  );

  it(
    "compares with the base itself when the histories never meet",
    async () => {
      const repo = await newRepo();
      const prod = await repo.commit({
        message: "base",
        files: { "page.md": PAGE },
      });
      await repo.git(["checkout", "-q", "--orphan", "alone"]);
      const mine = "one\nTWO\nthree\nfour\nfive\n";
      await repo.commit({ message: "own root", files: { "page.md": mine } });
      expect(await find(repo, prod, "page.md", mine)).toEqual({
        kind: "whole-file",
        reason: "no-merge-base",
      });
      expect(await find(repo, prod, "page.md", mine, MAX, prod)).toEqual({
        kind: "changed",
        base: prod,
        lines: new Set([2]),
      });
    },
    T,
  );

  it(
    "compares with the base itself when HEAD has no commit",
    async () => {
      const repo = await newRepo();
      const prod = await repo.commit({
        message: "base",
        files: { "page.md": PAGE },
      });
      await repo.git(["checkout", "-q", "--orphan", "empty"]);
      expect(await find(repo, prod, "page.md", PAGE, MAX, prod)).toEqual({
        kind: "changed",
        base: prod,
        lines: new Set(),
      });
      expect(await find(repo, prod, "gone.md", PAGE, MAX, prod)).toEqual({
        kind: "new-file",
        base: prod,
      });
    },
    T,
  );
});
