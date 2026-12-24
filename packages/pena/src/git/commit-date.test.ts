import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createTestRepo, type TestRepo } from "@tulis/testkit";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { parseCommitDate, readCommitDate } from "./commit-date.js";
import { findGit, type GitExecutable } from "./find-git.js";
import { createGitRunner, type GitRunner } from "./git-runner.js";

const TIMEOUT = 30_000;
let git: GitExecutable;
const repos: TestRepo[] = [];
const folders: string[] = [];

beforeAll(async () => {
  git = await findGit();
});

afterEach(() => {
  for (const repo of repos.splice(0)) repo.cleanup();
  for (const folder of folders.splice(0)) {
    rmSync(folder, { recursive: true, force: true });
  }
});

async function emptyRepo(): Promise<TestRepo> {
  const repo = await createTestRepo();
  repos.push(repo);
  return repo;
}

/** A commit whose author and committer dates are written by hand, so the committer offset is exact. */
async function commitAt(
  repo: TestRepo,
  authorStamp: string,
  committerStamp: string,
): Promise<string> {
  const folder = mkdtempSync(join(tmpdir(), "tulis-commit-date-"));
  folders.push(folder);
  const file = join(folder, "commit.txt");
  const emptyFile = join(folder, "empty.txt");
  writeFileSync(emptyFile, "");
  const emptyTree = (
    await repo.git(["hash-object", "-t", "tree", "-w", "--", emptyFile])
  ).trim();
  writeFileSync(
    file,
    `tree ${emptyTree}\nauthor A <a@example.com> ${authorStamp}\ncommitter C <c@example.com> ${committerStamp}\n\nmsg\n`,
  );
  return (
    await repo.git(["hash-object", "-t", "commit", "-w", "--", file])
  ).trim();
}

describe("readCommitDate", () => {
  it.each([
    {
      name: "+0100",
      committer: "1764162191 +0100",
      expected: "2025-11-26T14:03:11+01:00",
    },
    {
      name: "-0500",
      committer: "1764162191 -0500",
      expected: "2025-11-26T08:03:11-05:00",
    },
  ])(
    "returns the committer date with the commit's own offset, not the author date ($name)",
    { timeout: TIMEOUT },
    async ({ committer, expected }) => {
      const repo = await emptyRepo();
      const id = await commitAt(repo, "1700000000 +0000", committer);
      const runner = createGitRunner(git, repo.dir);
      expect(await readCommitDate(runner, id)).toBe(expected);
    },
  );

  it(
    "reads a commit made by the test helper",
    { timeout: TIMEOUT },
    async () => {
      const repo = await emptyRepo();
      const id = await repo.commit({
        message: "c",
        files: { "a.md": "1" },
        date: new Date("2026-03-05T10:20:30Z"),
      });
      const runner = createGitRunner(git, repo.dir);
      expect(await readCommitDate(runner, id)).toBe("2026-03-05T10:20:30Z");
    },
  );

  it(
    "ends a UTC date in Z when git writes it as +00:00",
    { timeout: TIMEOUT },
    async () => {
      const repo = await emptyRepo();
      // Stands in for an older git, so this runs on any version.
      const runner: GitRunner = {
        ...createGitRunner(git, repo.dir),
        run: () => Promise.resolve("2026-03-05T10:20:30+00:00\n"),
      };
      expect(await readCommitDate(runner, "a".repeat(40))).toBe(
        "2026-03-05T10:20:30Z",
      );
    },
  );

  it(
    "refuses a bad commit ID before git runs",
    { timeout: TIMEOUT },
    async () => {
      const repo = await emptyRepo();
      await repo.commit({ message: "c", files: { "a.md": "1" } });
      let runs = 0;
      const real = createGitRunner(git, repo.dir);
      const runner: GitRunner = {
        ...real,
        run: (...args) => {
          runs += 1;
          return real.run(...args);
        },
      };
      // Control: plain git happily takes these revisions.
      expect(
        (await repo.git(["log", "-1", "--format=%cI", "HEAD"])).trim(),
      ).not.toBe("");
      await expect(readCommitDate(runner, "HEAD")).rejects.toThrow(
        "Not a full object ID",
      );
      await expect(readCommitDate(runner, "--all")).rejects.toThrow(
        "Not a full object ID",
      );
      expect(runs).toBe(0);
    },
  );

  it(
    "rejects for a commit that is not in the repo",
    { timeout: TIMEOUT },
    async () => {
      const repo = await emptyRepo();
      await repo.commit({ message: "c", files: { "a.md": "1" } });
      const runner = createGitRunner(git, repo.dir);
      await expect(
        readCommitDate(runner, "0123456789abcdef0123456789abcdef01234567"),
      ).rejects.toThrow();
    },
  );
});

describe("parseCommitDate", () => {
  it("accepts a date with an offset or Z, and one trailing newline", () => {
    expect(parseCommitDate("2026-11-26T14:03:11+01:00\n")).toBe(
      "2026-11-26T14:03:11+01:00",
    );
    expect(parseCommitDate("2026-11-26T14:03:11-12:00")).toBe(
      "2026-11-26T14:03:11-12:00",
    );
    expect(parseCommitDate("2026-11-26T14:03:11Z\n")).toBe(
      "2026-11-26T14:03:11Z",
    );
  });

  it("leaves every other offset as it is", () => {
    for (const offset of ["-00:00", "+00:30", "+10:00", "-12:00"]) {
      const date = `2026-11-26T14:03:11${offset}`;
      expect(parseCommitDate(date)).toBe(date);
    }
  });

  it.each([
    ["empty", ""],
    ["only a newline", "\n"],
    ["a plain sentence", "not a date"],
    ["no offset", "2026-11-26T14:03:11"],
    ["a space instead of T", "2026-11-26 14:03:11 +01:00"],
    ["short offset", "2026-11-26T14:03:11+0100"],
    ["trailing text", "2026-11-26T14:03:11+01:00 extra"],
    ["leading text", "x2026-11-26T14:03:11+01:00"],
    ["a second line", "2026-11-26T14:03:11+01:00\nfoo"],
    ["two newlines", "2026-11-26T14:03:11+01:00\n\n"],
    ["markdown", "2026-11-26T14:03:11+01:00 [x](y) <b>"],
    ["two dates", "2026-11-26T14:03:11+01:00\n2026-11-26T14:03:11+01:00\n"],
  ])("refuses %s", (_label, text) => {
    expect(() => parseCommitDate(text)).toThrow("commit date");
  });

  it("does not echo control characters from hostile output", () => {
    const hostile = `${String.fromCodePoint(27)}[31mred\nfoo`;
    let message = "";
    try {
      parseCommitDate(hostile);
    } catch (error) {
      message = error instanceof Error ? error.message : "";
    }
    expect(message).toContain("commit date");
    expect(message).not.toContain(String.fromCodePoint(27));
  });
});
