import { cloneTestRepo, createTestRepo, type TestRepo } from "@tulis/testkit";
import { afterEach, describe, expect, it } from "vitest";
import { runCli } from "./run-cli.js";
import { capture, checkPageText, COMMIT_DATE } from "./test-support.js";

// Each test indexes a real repo; give each 30 seconds.
const T = 30_000;
const DAY_MS = 24 * 60 * 60 * 1000;

const repos: TestRepo[] = [];
afterEach(() => {
  for (const repo of repos.splice(0)) {
    repo.cleanup();
  }
});

/**
 * Eight pages that say "log in" and were last changed about eight years
 * (2,920 days) before the prod commit, and five pages that say "login" and
 * were last changed ten days before it.
 */
async function repoWithOldMajority(): Promise<TestRepo> {
  const repo = await createTestRepo();
  repos.push(repo);
  const old: Record<string, string> = {
    ".tulis/variants.yaml":
      'version: 1\ngroups:\n  - id: sign-in\n    kind: synonym\n    variants: ["log in", "login"]\n',
  };
  for (let i = 1; i <= 8; i++) {
    old[`docs/guides/old-${String(i)}.md`] = checkPageText("log in");
  }
  await repo.commit({
    message: "old pages",
    files: old,
    date: new Date(COMMIT_DATE.getTime() - 2920 * DAY_MS),
  });
  const recent: Record<string, string> = {};
  for (let i = 1; i <= 5; i++) {
    recent[`docs/guides/new-${String(i)}.md`] = checkPageText("login");
  }
  await repo.commit({
    message: "new pages",
    files: recent,
    date: new Date(COMMIT_DATE.getTime() - 10 * DAY_MS),
  });
  await repo.commit({
    message: "notes",
    files: { "notes.txt": "x\n" },
    date: COMMIT_DATE,
  });
  return repo;
}

function signInRow(report: string): string | undefined {
  return report.split("\n").find((line) => line.startsWith("| Sign in |"));
}

describe("recency in the CLI", () => {
  it(
    "makes the newer minority the house style in the report",
    { timeout: T },
    async () => {
      const repo = await repoWithOldMajority();
      const run = capture(repo.dir);
      expect(await runCli(["report", "--format", "markdown"], run.io)).toBe(0);
      const report = run.stdout();
      expect(report).toContain(
        "Newer pages count more: a page last changed 2 years before this snapshot counts half as much.",
      );
      // Eight old uses at 1/16 each against five new ones at about 1: about 91%.
      const row = signInRow(report) ?? "";
      expect(row).toMatch(/^\| Sign in \| login \| 9\d% \| 5 of 13 \| 5 \|/);

      const json = capture(repo.dir);
      expect(await runCli(["report", "--format", "json"], json.io)).toBe(0);
      const parsed = JSON.parse(json.stdout()) as { recency: unknown };
      expect(parsed.recency).toEqual({
        kind: "weighted",
        halfLifeDays: 730,
        complete: true,
      });
    },
  );

  it(
    "flags an old-style page and names the newer style",
    { timeout: T },
    async () => {
      const repo = await repoWithOldMajority();
      await repo.createBranch("work");
      await repo.checkout("work");
      await repo.commit({
        message: "fresh page",
        files: { "docs/guides/fresh.md": checkPageText("log in") },
      });
      const run = capture(repo.dir);
      expect(await runCli(["check", "docs/guides/fresh.md"], run.io)).toBe(0);
      const out = run.stdout();
      expect(out).toContain("1 flag: ");
      expect(out).toContain('You wrote    "log in"');
      expect(out).toContain('House style  "login"');
    },
  );

  it(
    "counts every page the same in a shallow clone, so the old majority has no clear style",
    { timeout: T },
    async () => {
      const source = await repoWithOldMajority();
      const clone = await cloneTestRepo(source, { depth: 1 });
      repos.push(clone);
      const run = capture(clone.dir);
      expect(await runCli(["report", "--format", "markdown"], run.io)).toBe(0);
      const report = run.stdout();
      expect(report).toContain(
        "Every page counts the same: this is a shallow clone, so Tulis can't tell which pages are newer.",
      );
      expect(report).not.toContain("Newer pages count more");
      // Eight of 13 is 62%, under the 80% threshold.
      const row = signInRow(report) ?? "";
      expect(row).toMatch(
        /^\| Sign in \| No clear style: .*\| 62% \| 8 of 13 \|/,
      );
    },
  );
});
