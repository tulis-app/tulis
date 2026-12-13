import { createTestRepo, type TestRepo } from "@tulis/testkit";

/** A page that differs from the stand-in corpus in one sentence. */
export const REWRITE_PAGE_TEXT =
  "# New page\n\nlogin to the SAP portal to begin\n";

/** A page with nothing to flag. */
export const PLAIN_PAGE_TEXT = "# Plain page\n\nRead part one of the guide.\n";

/**
 * A small stand-in for the GitLab corpus: eight docs under `doc/` that all
 * say "To begin, log in to the SAP portal.", so a page that writes "login to
 * the SAP portal to begin" gets a word flag and a sentence rewrite.
 */
export async function createStandInCorpus(
  extraFiles: Record<string, string> = {},
): Promise<{ repo: TestRepo; commit: string }> {
  const repo = await createTestRepo();
  const files: Record<string, string> = {
    ".tulis/variants.yaml":
      "version: 1\ngroups:\n  - id: log-in\n    kind: verb-noun\n    noun: login\n    verb: log in\n",
    ...extraFiles,
  };
  for (let i = 1; i <= 8; i++) {
    files[`doc/guides/guide-${String(i)}.md`] = [
      "# Set up the agent",
      "",
      "To begin, log in to the SAP portal.",
      "",
      `Then read part ${"x".repeat(i)} of the guide.`,
      "",
    ].join("\n");
  }
  const commit = await repo.commit({
    message: "docs",
    files,
    date: new Date("2026-01-01T12:00:00Z"),
  });
  return { repo, commit };
}
