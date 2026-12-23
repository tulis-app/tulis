import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  createGitRunner,
  findCacheLocation,
  findGit,
  readSavedPendingGroups,
} from "@tulis/pena";
import { createTestRepo, type TestRepo } from "@tulis/testkit";
import { afterEach, describe, expect, it } from "vitest";
import type { CliIo, CliPrompt } from "./cli-io.js";
import { runCli } from "./run-cli.js";
import { capture, COMMIT_DATE } from "./test-support.js";

const repos: TestRepo[] = [];
afterEach(() => {
  for (const repo of repos.splice(0)) {
    repo.cleanup();
  }
});

const TEAM_FILE = [
  "# Our team's word groups.",
  "version: 1",
  "groups:",
  "  - id: sign-in # keep both spellings",
  "    kind: synonym",
  '    variants: ["log in", "login"]',
  "",
].join("\n");

/** Two sets of sentence patterns; each set has two tails, so each word pair has two template pairs. */
const PATTERN_SENTENCES = [
  "Click the **Save** button.",
  "Select the **Save** button.",
  "Click the **Close** link now.",
  "Select the **Close** link now.",
  "Open the **Menu** panel here.",
  "View the **Menu** panel here.",
  "Open the **Tab** page now.",
  "View the **Tab** page now.",
];

function guide(n: number, own: string): string {
  return [
    `# Guide ${String(n)}`,
    "",
    ...PATTERN_SENTENCES.flatMap((sentence) => [sentence, ""]),
    own,
    "",
  ].join("\n");
}

/** Four guides with every pattern, and ten more that only ever say "click". */
async function makeRepo(): Promise<TestRepo> {
  const repo = await createTestRepo();
  repos.push(repo);
  const files: Record<string, string> = { ".tulis/variants.yaml": TEAM_FILE };
  for (let n = 1; n <= 4; n += 1) {
    files[`docs/guide-${String(n)}.md`] = guide(n, `Topic ${String(n)}.`);
  }
  for (let n = 1; n <= 40; n += 1) {
    files[`docs/more-${String(n)}.md`] =
      `# More ${String(n)}\n\nClick the **Next** button to go on.\n`;
  }
  await repo.commit({ message: "docs", files, date: COMMIT_DATE });
  return repo;
}

function fakePrompt(): CliPrompt & { questions: string[] } {
  const questions: string[] = [];
  return {
    interactive: true,
    questions,
    ask(question) {
      questions.push(question);
      return Promise.resolve(undefined);
    },
    close() {
      // Nothing to let go of.
    },
  };
}

async function listedIds(repo: TestRepo): Promise<string[]> {
  const run = capture(repo.dir);
  expect(await runCli(["variants"], run.io)).toBe(0);
  // The ID ends each row of the table, between its rule and the next gap.
  const lines = run.stdout().split("\n");
  const rule = lines.findIndex((line) => line.startsWith("  ---"));
  if (rule === -1) return [];
  const rows = lines.slice(rule + 1, lines.indexOf("", rule));
  return rows.map((row) => row.split(" ").at(-1) ?? "");
}

async function savedIds(repo: TestRepo): Promise<string[]> {
  const git = await findGit();
  const runner = createGitRunner(git, repo.dir);
  const saved = await readSavedPendingGroups(await findCacheLocation(runner));
  return (saved?.groups ?? []).map((group) => group.id);
}

function io(
  repo: TestRepo,
  prompt?: CliPrompt,
): { run: ReturnType<typeof capture>; io: CliIo } {
  const run = capture(repo.dir);
  return { run, io: prompt === undefined ? run.io : { ...run.io, prompt } };
}

describe("tulis variants, end to end", () => {
  it(
    "finds two pairs, accepts one, rejects one, and both are gone after the next index",
    { timeout: 60_000 },
    async () => {
      const repo = await makeRepo();
      expect(await runCli(["index"], capture(repo.dir).io)).toBe(0);
      expect(await listedIds(repo)).toEqual(["click-select", "open-view"]);

      // A page on a branch that uses the less common word.
      await repo.createBranch("work");
      await repo.checkout("work");
      writeFileSync(
        join(repo.dir, "docs", "new.md"),
        "# New page\n\nSelect the **Go** button.\n",
      );
      const before = io(repo);
      expect(
        await runCli(["check", "docs/new.md", "--scope", "file"], before.io),
      ).toBe(0);
      expect(before.run.stdout()).toContain("No flags.");
      expect(before.run.stdout()).not.toContain("House style");

      const accept = io(repo);
      expect(
        await runCli(["variants", "accept", "click-select"], accept.io),
      ).toBe(0);
      expect(
        readFileSync(join(repo.dir, ".tulis", "variants.yaml"), "utf8"),
      ).toBe(
        [
          "# Our team's word groups.",
          "version: 1",
          "groups:",
          "  - id: sign-in # keep both spellings",
          "    kind: synonym",
          '    variants: ["log in", "login"]',
          "  - id: click-select",
          "    kind: synonym",
          '    variants: ["click", "select"]',
          "    source: discovered",
          "",
        ].join("\n"),
      );

      const after = io(repo);
      expect(
        await runCli(["check", "docs/new.md", "--scope", "file"], after.io),
      ).toBe(0);
      const text = after.run.stdout();
      expect(text).toContain("1 flag: ");
      expect(text).toContain('You wrote    "select"');
      expect(text).toContain('House style  "click"');

      // The check rebuilt the cache for the new word groups; the saved
      // suggestions are kept, and the accepted pair is no longer shown.
      expect(await listedIds(repo)).toEqual(["open-view"]);

      const reject = io(repo);
      expect(await runCli(["variants", "reject", "open-view"], reject.io)).toBe(
        0,
      );
      const file = readFileSync(
        join(repo.dir, ".tulis", "variants.yaml"),
        "utf8",
      );
      expect(file).toContain("# Our team's word groups.");
      expect(file).toContain("# keep both spellings");
      expect(file).toContain("rejected:");

      expect(await runCli(["index"], capture(repo.dir).io)).toBe(0);
      expect(await listedIds(repo)).toEqual([]);
      const ids = await savedIds(repo);
      expect(ids).not.toContain("click-select");
      expect(ids).not.toContain("open-view");

      const prompt = fakePrompt();
      const review = io(repo, prompt);
      expect(await runCli(["variants", "review"], review.io)).toBe(0);
      expect(review.run.stdout()).toBe("No word pairs to suggest.\n");
      expect(prompt.questions).toEqual([]);
    },
  );
});
