import { createTestRepo, type TestRepo } from "@tulis/testkit";
import { afterEach, describe, expect, it } from "vitest";
import { runCli } from "./run-cli.js";
import { capture, COMMIT_DATE } from "./test-support.js";

// Each test indexes a real repo; give each 30 seconds.
const T = 30_000;
const SENTENCE =
  "Tulis shows the language tag habit but never flags a block without a tag: leaving the tag off is often a fair choice for that block, and Tulis can't tell it from a slip.";
const PAGE = "docs/guides/new-page.md";

const repos: TestRepo[] = [];
afterEach(() => {
  for (const repo of repos.splice(0)) {
    repo.cleanup();
  }
});

function guide(extra: readonly string[]): string {
  return [
    "# Set up the agent",
    "",
    "## Next steps",
    "",
    "You log in first.",
    "",
    "```json",
    '{ "name": "agent" }',
    "```",
    "",
    ...extra,
  ].join("\n");
}

/** Eight docs that tag every code block, then a work branch with a page that has one untagged block. */
async function repoWithUntaggedPage(): Promise<TestRepo> {
  const repo = await createTestRepo();
  repos.push(repo);
  const files: Record<string, string> = {};
  for (let i = 1; i <= 8; i++) {
    files[`docs/guides/guide-${String(i)}.md`] = guide([]);
  }
  await repo.commit({ message: "prod docs", files, date: COMMIT_DATE });
  await repo.createBranch("work");
  await repo.checkout("work");
  await repo.commit({
    message: "new page",
    files: {
      [PAGE]: guide(["```", '{ "name": "other" }', "```", ""]),
    },
  });
  return repo;
}

describe("a report-only check", () => {
  it(
    "is never flagged by tulis check, in text or JSON",
    { timeout: T },
    async () => {
      const repo = await repoWithUntaggedPage();
      const text = capture(repo.dir);
      expect(await runCli(["check", PAGE], text.io)).toBe(0);
      expect(text.stdout()).not.toContain("Language tag");
      expect(text.stdout()).not.toContain("code.lang-tag");
      expect(text.stdout()).toContain(
        "found nothing that differs from your house style",
      );

      const json = capture(repo.dir);
      expect(await runCli(["check", PAGE, "--format", "json"], json.io)).toBe(
        0,
      );
      expect(json.stdout()).not.toContain("code.lang-tag");
      const parsed = JSON.parse(json.stdout()) as { flags: unknown[] };
      expect(parsed.flags).toEqual([]);
    },
  );

  it(
    "still shows the habit and the sentence in tulis report",
    { timeout: T },
    async () => {
      const repo = await repoWithUntaggedPage();
      const run = capture(repo.dir);
      expect(await runCli(["report"], run.io)).toBe(0);
      const lines = run.stdout().split("\n");
      const row = lines.findIndex((line) =>
        line.startsWith("| Language tag on code blocks | Present |"),
      );
      expect(row).toBeGreaterThan(0);
      expect(lines.filter((line) => line === SENTENCE)).toHaveLength(1);
      expect(lines.indexOf(SENTENCE)).toBeGreaterThan(row);
    },
  );
});
