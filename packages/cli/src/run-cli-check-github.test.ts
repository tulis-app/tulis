import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createTestRepo, type TestRepo } from "@tulis/testkit";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { runCli } from "./run-cli.js";
import { capture, type Captured } from "./test-support.js";

const T = { timeout: 30_000 };
const A = "docs/guides/a.md";
const B = "docs/guides/b.md";
const PATTERN = "docs/guides/pattern.md";
const NOTES = "notes.txt";

function guide(signIn: string, heading = "Next steps"): string {
  return [
    "# Set up the agent",
    "",
    `## ${heading}`,
    "",
    `You ${signIn} first.`,
    "",
    "To begin, open the SAP portal.",
    "",
  ].join("\n");
}

let repo: TestRepo;

beforeAll(async () => {
  repo = await createTestRepo();
  const files: Record<string, string> = {
    ".tulis/variants.yaml":
      'version: 1\ngroups:\n  - id: sign-in\n    kind: synonym\n    variants: ["log in", "login"]\n',
  };
  for (let i = 1; i <= 31; i++) {
    files[`docs/guides/guide-${String(i)}.md`] = guide(
      i === 31 ? "login" : "log in",
    );
  }
  await repo.commit({ message: "prod docs", files });
  await repo.createBranch("work");
  await repo.checkout("work");
  repo.writeFile(A, guide("login", "Next steps."));
  repo.writeFile(B, guide("log in", "Next steps."));
  repo.writeFile(PATTERN, "# New page\n\nOpen the SAP\nportal to begin.\n");
  repo.writeFile(NOTES, "login\n");
  // Dismissals make the word flag a hint and hide PATTERN's other checks.
  mkdirSync(join(repo.dir, ".tulis", "decisions"), { recursive: true });
  const entries = [
    ["term.sign-in", 1],
    ["shape.intro", 5],
    ["phrasing.purpose-clause", 5],
  ].map(
    ([check, count]) =>
      `  - check: ${String(check)}\n    count: ${String(count)}\n    last: "2026-12-01"\n`,
  );
  writeFileSync(
    join(repo.dir, ".tulis", "decisions", "ada.yaml"),
    `version: 1\ndismissals:\n${entries.join("")}`,
  );
}, 60_000);

afterAll(() => {
  repo.cleanup();
});

async function github(
  args: readonly string[],
): Promise<{ code: number; run: Captured }> {
  const run = capture(repo.dir, {
    env: { ...process.env, GITHUB_ACTIONS: "" },
  });
  const code = await runCli(["check", ...args, "--format", "github"], run.io);
  return { code, run };
}

describe("tulis check --format github", () => {
  it("prints strong notes, then hints, then the summary", T, async () => {
    const { code, run } = await github([A, NOTES, B]);
    expect(code).toBe(0);
    const punct = (file: string): string =>
      `::warning file=${file},line=3,col=4,endLine=3,endColumn=15,title=Tulis heading.end-punct::31 "docs" docs use No punctuation. This page uses Period`;
    expect(run.stdout().split("\n")).toEqual([
      punct(A),
      punct(B),
      `::notice file=${A},line=5,col=5,endLine=5,endColumn=10,title=Tulis term.sign-in::30 "docs" docs write "log in", 1 writes "login"`,
      "Tulis checked 2 pages and found 3 places that differ from your house style. 1 page wasn't checked.",
      "",
    ]);
    expect(run.stderr()).toBe(
      `Tulis only checks Markdown pages (.md and .mdx files), so it didn't check ${NOTES}.\n`,
    );
  });

  it("prints a rewrite over two lines without columns", T, async () => {
    const { run } = await github([PATTERN]);
    expect(run.stdout().split("\n")).toEqual([
      expect.stringMatching(
        /^::warning file=docs\/guides\/pattern\.md,line=3,endLine=4,title=Tulis template\.rewrite::31 of your docs write this kind of sentence this way: "To begin, open the SAP portal\."$/,
      ),
      "Tulis checked 1 page and found 1 place that differs from your house style.",
      "",
    ]);
    expect(run.stderr()).toBe("");
  });

  it("exits by --fail-on as the other formats do", T, async () => {
    expect((await github([A])).code).toBe(0);
    expect((await github([A, "--fail-on", "strong"])).code).toBe(1);
    expect((await github([PATTERN, "--fail-on", "hint"])).code).toBe(1);
    expect((await github([NOTES, "--fail-on", "hint"])).code).toBe(0);
    const bad = await github([A, "gone.md", "--fail-on", "hint"]);
    expect(bad.code).toBe(2);
    expect(bad.run.stdout()).toBe("");
  });
});
