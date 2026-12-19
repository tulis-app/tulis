import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createTestRepo, type TestRepo } from "@tulis/testkit";
import { afterEach, describe, expect, it } from "vitest";
import { runCli } from "./run-cli.js";
import { capture } from "./test-support.js";

const repos: TestRepo[] = [];
afterEach(() => {
  for (const repo of repos.splice(0)) {
    repo.cleanup();
  }
});

const PAGE = "docs/guides/new-page.md";
const SIGN_IN = "term.sign-in";
const END_PUNCT = "heading.end-punct";
const VARIANTS =
  'version: 1\ngroups:\n  - id: sign-in\n    kind: synonym\n    variants: ["log in", "login"]\n';

function guide(signIn: string): string {
  return `# Set up the agent\n\n## Next steps\n\nYou ${signIn} first.\n`;
}

/**
 * Thirty prod pages say "log in" and one says "login", so the word flag sits
 * just above the strong line. Headings never end in a full stop, so the page
 * below (a heading with one) gets a second flag, which is never dismissed.
 */
async function newRepo(extra: Record<string, string> = {}): Promise<TestRepo> {
  const repo = await createTestRepo();
  repos.push(repo);
  const files: Record<string, string> = {
    ".tulis/variants.yaml": VARIANTS,
    ...extra,
  };
  for (let i = 1; i <= 31; i++) {
    files[`docs/guides/guide-${String(i)}.md`] = guide(
      i === 31 ? "login" : "log in",
    );
  }
  await repo.commit({
    message: "prod docs",
    files,
    date: new Date("2026-01-01T12:00:00Z"),
  });
  await repo.createBranch("work");
  await repo.checkout("work");
  repo.writeFile(
    PAGE,
    "# Set up the agent\n\n## Next steps.\n\nYou login first.\n",
  );
  return repo;
}

function decisions(repo: TestRepo, fileName: string, text: string): void {
  const folder = join(repo.dir, ".tulis", "decisions");
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, fileName), text);
}

function dismissed(check: string, count: number): string {
  return `version: 1\ndismissals:\n  - check: ${check}\n    count: ${String(count)}\n    last: "2026-12-01"\n`;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

async function jsonFlags(
  repo: TestRepo,
): Promise<Record<string, Record<string, unknown>>> {
  const run = capture(repo.dir);
  expect(
    await runCli(
      ["check", PAGE, "--scope", "file", "--format", "json"],
      run.io,
    ),
  ).toBe(0);
  const parsed: unknown = JSON.parse(run.stdout());
  if (!isRecord(parsed) || !Array.isArray(parsed["flags"])) {
    throw new Error("expected flags");
  }
  const byCheck: Record<string, Record<string, unknown>> = {};
  for (const flag of parsed["flags"] as unknown[]) {
    if (isRecord(flag) && typeof flag["checkId"] === "string") {
      byCheck[flag["checkId"]] = flag;
    }
  }
  return byCheck;
}

async function textOf(repo: TestRepo): Promise<string> {
  const run = capture(repo.dir);
  expect(await runCli(["check", PAGE, "--scope", "file"], run.io)).toBe(0);
  return run.stdout();
}

/** Every "How sure" line of the output. */
function howSureLines(text: string): string[] {
  return text.split("\n").filter((line) => line.startsWith("   How sure:"));
}

describe("tulis check: team dismissals", () => {
  it(
    "lowers a flag with each dismissal and drops it at 5, leaving other checks alone",
    { timeout: 120_000 },
    async () => {
      const repo = await newRepo();

      const before = await jsonFlags(repo);
      const signIn = before[SIGN_IN];
      const punct = before[END_PUNCT];
      if (signIn === undefined || punct === undefined) {
        throw new Error("expected both flags");
      }
      expect(signIn["level"]).toBe("strong");
      expect(signIn["dismissals"]).toBe(0);
      expect(punct["dismissals"]).toBe(0);
      const strongText = await textOf(repo);
      expect(strongText).toContain("found 2 places that differ");
      expect(howSureLines(strongText)).toHaveLength(2);
      expect(strongText).not.toContain("dismissed this");

      // One writer, one dismissal.
      decisions(repo, "ada.yaml", dismissed(SIGN_IN, 1));
      const one = await jsonFlags(repo);
      const oneSignIn = one[SIGN_IN];
      if (oneSignIn === undefined) {
        throw new Error("expected the word flag");
      }
      expect(oneSignIn["level"]).toBe("hint");
      expect(oneSignIn["dismissals"]).toBe(1);
      expect(Number(oneSignIn["confidence"])).toBeLessThan(
        Number(signIn["confidence"]),
      );
      expect(one[END_PUNCT]).toEqual(punct);
      const hintText = await textOf(repo);
      expect(hintText).toContain(
        "   How sure:     Hint. Your team dismissed this 1 time.\n",
      );
      expect(hintText).toContain("found 2 places that differ");

      // Two writers, 5 in all.
      decisions(repo, "ada.yaml", dismissed(SIGN_IN, 3));
      decisions(repo, "ben.yaml", dismissed(SIGN_IN, 2));
      const five = await jsonFlags(repo);
      expect(five[SIGN_IN]).toBeUndefined();
      expect(five[END_PUNCT]).toEqual(punct);
      const goneText = await textOf(repo);
      expect(goneText).toContain("found 1 place that differs");
      expect(goneText).not.toContain("dismissed this");
      expect(goneText).toContain(`Line 3`);
      expect(howSureLines(goneText)).toHaveLength(1);
    },
  );

  it(
    "adds up writers below 5 and shows the total",
    { timeout: 120_000 },
    async () => {
      const repo = await newRepo();
      decisions(repo, "ada.yaml", dismissed(SIGN_IN, 2));
      decisions(repo, "ben.yaml", dismissed(SIGN_IN, 1));
      expect(await textOf(repo)).toContain(
        "   How sure:     Hint. Your team dismissed this 3 times.\n",
      );
      const flags = await jsonFlags(repo);
      expect(flags[SIGN_IN]?.["dismissals"]).toBe(3);
    },
  );

  it(
    "does not count a broken decisions file, and still shows its warning",
    { timeout: 120_000 },
    async () => {
      const repo = await newRepo();
      decisions(repo, "ada.yaml", dismissed(SIGN_IN, 1));
      // Four more would reach 5 if this file counted; it has an error.
      decisions(
        repo,
        "ben.yaml",
        `version: 1\ndismissals:\n  - check: ${SIGN_IN}\n    count: 4\n    last: "not a day"\n`,
      );
      const run = capture(repo.dir);
      expect(await runCli(["check", PAGE, "--scope", "file"], run.io)).toBe(0);
      expect(run.stderr()).toContain(".tulis/decisions/ben.yaml");
      const text = await textOf(repo);
      expect(text).toContain(
        "   How sure:     Hint. Your team dismissed this 1 time.\n",
      );
      const flags = await jsonFlags(repo);
      expect(flags[SIGN_IN]?.["dismissals"]).toBe(1);
    },
  );

  it(
    "leaves the output as it was when nobody dismissed anything",
    { timeout: 120_000 },
    async () => {
      const repo = await newRepo();
      const plain = await textOf(repo);
      // A dismissal of a check this page has no flag for changes nothing.
      decisions(repo, "ada.yaml", dismissed("heading.case.h1", 3));
      expect(await textOf(repo)).toBe(plain);
      rmSync(join(repo.dir, ".tulis", "decisions"), { recursive: true });
      expect(await textOf(repo)).toBe(plain);
    },
  );
});
