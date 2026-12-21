import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { TestRepo } from "@tulis/testkit";
import { runCli } from "./run-cli.js";
import {
  FIX_PAGE,
  capture,
  checkPageText,
  repoForCheck,
  repoForFix,
} from "./test-support.js";

const repos: TestRepo[] = [];
afterEach(() => {
  for (const repo of repos.splice(0)) {
    repo.cleanup();
  }
});

async function fixRepo(): Promise<TestRepo> {
  const repo = await repoForFix();
  repos.push(repo);
  return repo;
}

const FIXED_PAGE = [
  "# Set up the agent",
  "",
  "## Next steps",
  "",
  "You log in first.",
  "",
  "Then log in again.",
  "",
  "## Next Steps",
  "",
].join("\n");

/** The page's text with the elapsed time and commit hidden, so tests can compare whole outputs. */
function withoutTook(out: string): string {
  return out.replace(/Took [0-9.]+ s \(commit [0-9a-f]+\)\./, "TOOK");
}

function checkFlagIds(stdout: string): string[] {
  const data: unknown = JSON.parse(stdout);
  if (typeof data !== "object" || data === null || !("flags" in data)) {
    return [];
  }
  const flags = data.flags;
  if (!Array.isArray(flags)) return [];
  return flags.map((flag: unknown) =>
    typeof flag === "object" && flag !== null && "checkId" in flag
      ? String(flag.checkId)
      : "",
  );
}

describe("tulis fix", () => {
  it(
    "shows a diff and leaves the page unchanged",
    { timeout: 30_000 },
    async () => {
      const repo = await fixRepo();
      const before = readFileSync(join(repo.dir, FIX_PAGE), "utf8");
      const run = capture(repo.dir);
      expect(await runCli(["fix", FIX_PAGE], run.io)).toBe(0);
      expect(withoutTook(run.stdout())).toBe(
        [
          `Tulis can fix 2 places in ${FIX_PAGE}.`,
          "",
          `--- ${FIX_PAGE}`,
          `+++ ${FIX_PAGE} (fixed)`,
          "@@ line 5 @@",
          "-You login first.",
          "+You log in first.",
          "@@ line 7 @@",
          "-Then login again.",
          "+Then log in again.",
          "",
          "Nothing has changed yet. To make these changes, run:",
          `  tulis fix ${FIX_PAGE} --write`,
          `1 other place needs a person: run tulis check ${FIX_PAGE} to see it.`,
          "TOOK",
          "",
        ].join("\n"),
      );
      expect(run.stdout()).toMatch(
        /Took [0-9.]+ s \(commit [0-9a-f]{7}\)\.\n$/,
      );
      expect(readFileSync(join(repo.dir, FIX_PAGE), "utf8")).toBe(before);
    },
  );

  it(
    "saves exactly the fixed text with --write, and check then shows no word flag",
    { timeout: 30_000 },
    async () => {
      const repo = await fixRepo();
      const run = capture(repo.dir);
      expect(await runCli(["fix", FIX_PAGE, "--write"], run.io)).toBe(0);
      expect(withoutTook(run.stdout())).toBe(
        [
          `Tulis fixed 2 places in ${FIX_PAGE}.`,
          `1 other place needs a person: run tulis check ${FIX_PAGE} to see it.`,
          "TOOK",
          "",
        ].join("\n"),
      );
      expect(readFileSync(join(repo.dir, FIX_PAGE), "utf8")).toBe(FIXED_PAGE);

      const check = capture(repo.dir);
      expect(
        await runCli(["check", FIX_PAGE, "--format", "json"], check.io),
      ).toBe(0);
      expect(checkFlagIds(check.stdout())).toEqual(["heading.case.h2plus"]);
    },
  );

  it("says there is nothing to fix", { timeout: 30_000 }, async () => {
    const repo = await repoForCheck();
    repos.push(repo);
    const page = "docs/guides/clean.md";
    await repo.commit({
      message: "clean page",
      files: { [page]: checkPageText("log in", []) },
      date: new Date("2026-01-02T12:00:00Z"),
    });
    for (const args of [
      ["fix", page],
      ["fix", page, "--write"],
    ]) {
      const run = capture(repo.dir);
      expect(await runCli(args, run.io)).toBe(0);
      expect(withoutTook(run.stdout())).toBe(
        `Tulis found nothing to fix in ${page}.\nTOOK\n`,
      );
    }
    expect(readFileSync(join(repo.dir, page), "utf8")).toBe(
      checkPageText("log in", []),
    );
  });

  it(
    "counts a flag that has no fix and says how to see it",
    { timeout: 30_000 },
    async () => {
      const repo = await repoForCheck();
      repos.push(repo);
      const page = "docs/guides/heading.md";
      await repo.commit({
        message: "heading page",
        files: {
          [page]: "# Set up the agent\n\n## Next Steps\n\nYou log in first.\n",
        },
        date: new Date("2026-01-02T12:00:00Z"),
      });
      const run = capture(repo.dir);
      expect(await runCli(["fix", page], run.io)).toBe(0);
      expect(withoutTook(run.stdout())).toBe(
        [
          `Tulis found nothing to fix in ${page}.`,
          `1 other place needs a person: run tulis check ${page} to see it.`,
          "TOOK",
          "",
        ].join("\n"),
      );
    },
  );

  it(
    "fixes an unchanged old line only with --scope file",
    { timeout: 30_000 },
    async () => {
      const repo = await repoForCheck();
      repos.push(repo);
      const guide = "docs/guides/guide-1.md";
      await repo.commit({
        message: "edit",
        files: {
          [guide]: checkPageText("log in", [
            "Old drift: please login again.",
            "",
            "Then login to the app.",
            "",
          ]),
        },
        date: new Date("2026-01-02T12:00:00Z"),
      });

      const changed = capture(repo.dir);
      expect(await runCli(["fix", guide], changed.io)).toBe(0);
      expect(changed.stdout()).toContain("Tulis can fix 1 place in");
      expect(changed.stdout()).not.toContain("Old drift");
      expect(changed.stdout()).toContain(
        "  tulis fix docs/guides/guide-1.md --write\n",
      );

      const whole = capture(repo.dir);
      expect(await runCli(["fix", guide, "--scope", "file"], whole.io)).toBe(0);
      expect(whole.stdout()).toContain("Tulis can fix 2 places in");
      expect(whole.stdout()).toContain("-Old drift: please login again.");
      expect(whole.stdout()).toContain("+Old drift: please log in again.");
      expect(whole.stdout()).toContain(
        "  tulis fix docs/guides/guide-1.md --scope file --write\n",
      );
    },
  );

  it(
    "says a page that is not Markdown was not checked",
    { timeout: 30_000 },
    async () => {
      const repo = await repoForCheck({ "notes.txt": "login\n" });
      repos.push(repo);
      const run = capture(repo.dir);
      expect(await runCli(["fix", "notes.txt"], run.io)).toBe(0);
      expect(run.stdout()).toBe(
        "Tulis only checks Markdown pages (.md and .mdx files), so it didn't check notes.txt.\n",
      );
      expect(readFileSync(join(repo.dir, "notes.txt"), "utf8")).toBe("login\n");
    },
  );

  it(
    "prints the same warnings and notes as check on stderr",
    { timeout: 30_000 },
    async () => {
      const repo = await repoForCheck({
        ".tulis/decisions/bad.yaml": "version: [\n",
      });
      repos.push(repo);
      const page = "docs/guides/warn.md";
      await repo.commit({
        message: "page with a bad ignore comment",
        files: {
          [page]: checkPageText("login", ["<!-- tulis-ignore-end -->", ""]),
        },
        date: new Date("2026-01-02T12:00:00Z"),
      });
      const run = capture(repo.dir);
      expect(await runCli(["fix", page], run.io)).toBe(0);
      expect(run.stderr()).toContain(".tulis/decisions/bad.yaml line 2:");
      expect(run.stderr()).toContain(
        "Line 7: tulis-ignore-end has no tulis-ignore-start before it",
      );
      expect(run.stdout()).toContain("Tulis can fix 1 place in");
    },
  );

  it(
    "warns when the whole page had to be checked because the branch has no merge base",
    { timeout: 30_000 },
    async () => {
      const repo = await repoForCheck();
      repos.push(repo);
      await repo.git(["checkout", "-q", "--orphan", "lonely"]);
      await repo.commit({
        message: "lonely page",
        files: { "docs/guides/lonely.md": checkPageText("login", []) },
        date: new Date("2026-01-02T12:00:00Z"),
      });
      const run = capture(repo.dir);
      expect(await runCli(["fix", "docs/guides/lonely.md"], run.io)).toBe(0);
      expect(run.stderr()).toContain("find where your branch split off");
      expect(run.stdout()).toContain("Tulis can fix 1 place in");
    },
  );

  it(
    "prints team file notes when the page is not checked",
    { timeout: 30_000 },
    async () => {
      const repo = await repoForCheck({
        "notes.txt": "login\n",
        ".tulis/decisions/bad.yaml": "version: [\n",
      });
      repos.push(repo);
      const run = capture(repo.dir);
      expect(await runCli(["fix", "notes.txt"], run.io)).toBe(0);
      expect(run.stderr()).toContain(".tulis/decisions/bad.yaml line 2:");
    },
  );

  it("reports the time the command took", { timeout: 30_000 }, async () => {
    const repo = await fixRepo();
    const run = capture(repo.dir);
    expect(await runCli(["fix", FIX_PAGE], run.io)).toBe(0);
    // Building the index takes well over 50 ms, so a time of 0.0 s means the
    // elapsed time was lost.
    expect(run.stdout()).not.toContain("Took 0.0 s");
  });

  it("refuses a missing page with exit 2", { timeout: 30_000 }, async () => {
    const repo = await fixRepo();
    const run = capture(repo.dir);
    expect(await runCli(["fix", "docs/none.md"], run.io)).toBe(2);
    expect(run.stdout()).toBe("");
    expect(run.stderr()).toContain("docs/none.md");
  });

  it("reports usage errors with exit 2", { timeout: 30_000 }, async () => {
    const repo = await fixRepo();
    const bad = capture(repo.dir);
    expect(await runCli(["fix", FIX_PAGE, "--scope", "bad"], bad.io)).toBe(2);
    expect(bad.stderr()).toContain("--scope");
    expect(bad.stdout()).toBe("");

    const none = capture(repo.dir);
    expect(await runCli(["fix"], none.io)).toBe(2);
    expect(none.stderr()).toContain("Tell Tulis which page");
    expect(none.stdout()).toBe("");

    const format = capture(repo.dir);
    expect(await runCli(["fix", FIX_PAGE, "--format", "json"], format.io)).toBe(
      2,
    );
    expect(format.stderr()).toContain("--format");
    expect(format.stdout()).toBe("");
  });

  it("shows help", async () => {
    const run = capture(process.cwd());
    expect(await runCli(["fix", "--help"], run.io)).toBe(0);
    const help = run.stdout().replace(/\s+/g, " ");
    expect(help).toContain("Usage: tulis fix [options] <file>");
    expect(help).toContain(
      "Fix the places in one page that Tulis can fix on its own.",
    );
    expect(help).toContain("file The Markdown page to fix.");
    expect(help).toContain(
      "--scope <scope> Which lines to fix: changed (only the lines you changed, the default) or file (the whole page).",
    );
    expect(help).toContain(
      "--write Save the fixes to the page. Without it, Tulis only shows them.",
    );
    expect(help).not.toContain("--format");
  });
});
