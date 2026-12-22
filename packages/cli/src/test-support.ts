import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createTestRepo, type TestRepo } from "@tulis/testkit";
import type { CliIo } from "./cli-io.js";

/** What the commit and "now" in tests are fixed to, so the age is "3 days ago". */
export const COMMIT_DATE = new Date("2026-01-01T12:00:00Z");
export const NOW = new Date("2026-01-04T12:00:00Z");

export interface Captured {
  readonly io: CliIo;
  stdout(): string;
  stderr(): string;
  /** Every write to stderr, in order. */
  stderrWrites(): readonly string[];
}

export function capture(
  cwd: string,
  options: { tty?: boolean; env?: NodeJS.ProcessEnv } = {},
): Captured {
  const out: string[] = [];
  const err: string[] = [];
  return {
    io: {
      cwd,
      env: options.env ?? process.env,
      stdout: {
        write(text) {
          out.push(text);
        },
      },
      stderr: {
        isTTY: options.tty === true,
        write(text) {
          err.push(text);
        },
      },
      now: () => NOW,
    },
    stdout: () => out.join(""),
    stderr: () => err.join(""),
    stderrWrites: () => err,
  };
}

/** A repo on main with `count` short docs under docs/. */
export async function repoWithDocs(
  count = 7,
  extra: Readonly<Record<string, string>> = {},
): Promise<TestRepo> {
  const repo = await createTestRepo();
  const files: Record<string, string> = { ...extra };
  for (let i = 1; i <= count; i++) {
    files[`docs/guide-${String(i)}.md`] =
      `# Guide ${String(i)}\n\nThis page explains the setup.\n\n## Steps\n\nRun the tool.\n`;
  }
  await repo.commit({ message: "docs", files, date: COMMIT_DATE });
  return repo;
}

/** One prod page: sentence-case headings, and the sign-in word as given. */
export function checkPageText(
  signIn: "log in" | "login",
  extra: readonly string[] = [],
): string {
  return [
    "# Set up the agent",
    "",
    "## Next steps",
    "",
    `You ${signIn} first.`,
    "",
    ...extra,
  ].join("\n");
}

/**
 * A repo whose prod branch (main) has eight pages under docs/guides/ that all
 * say "log in" (a team variants file makes "login" its other form), and which is checked out on a branch called "work".
 * `docs/guides/guide-1.md` also holds an old "login" line that prod already has.
 */
export async function repoForCheck(
  extra: Readonly<Record<string, string>> = {},
): Promise<TestRepo> {
  const repo = await createTestRepo();
  const files: Record<string, string> = {
    ".tulis/variants.yaml":
      'version: 1\ngroups:\n  - id: sign-in\n    kind: synonym\n    variants: ["log in", "login"]\n',
    ...extra,
  };
  for (let i = 1; i <= 8; i++) {
    files[`docs/guides/guide-${String(i)}.md`] = checkPageText(
      "log in",
      i === 1 ? ["Old drift: please login again.", ""] : [],
    );
  }
  await repo.commit({ message: "prod docs", files, date: COMMIT_DATE });
  await repo.createBranch("work");
  await repo.checkout("work");
  return repo;
}

/** Where `tulis index` saves the suggested word pairs in a test repo. */
export function pendingListPath(repo: TestRepo): string {
  return join(repo.dir, ".git", "tulis", "pending.json");
}

/** Saves a suggested-pairs file straight into the test repo, as `tulis index` would. */
export function savePendingList(repo: TestRepo, text: string): void {
  mkdirSync(join(repo.dir, ".git", "tulis"), { recursive: true });
  writeFileSync(pendingListPath(repo), text);
}

/** The page `repoForFix` adds on the work branch. */
export const FIX_PAGE = "docs/guides/fresh.md";

/**
 * `repoForCheck` plus a new page on the work branch with two "login" words
 * (each has a fix) and a title-case heading (flagged, but no fix).
 */
export async function repoForFix(): Promise<TestRepo> {
  const repo = await repoForCheck();
  await repo.commit({
    message: "new page",
    files: {
      [FIX_PAGE]: checkPageText("login", [
        "Then login again.",
        "",
        "## Next Steps",
        "",
      ]),
    },
    date: new Date("2026-01-02T12:00:00Z"),
  });
  return repo;
}

/** The first entry of `pages` in what `tulis check --format json` printed. */
export function firstPage(stdout: string): Record<string, unknown> {
  const parsed: unknown = JSON.parse(stdout);
  const pages: unknown =
    typeof parsed === "object" && parsed !== null && "pages" in parsed
      ? parsed.pages
      : undefined;
  const page: unknown = Array.isArray(pages) ? pages[0] : undefined;
  if (typeof page !== "object" || page === null || Array.isArray(page)) {
    throw new Error("expected a page in the JSON");
  }
  return Object.fromEntries(Object.entries(page));
}
