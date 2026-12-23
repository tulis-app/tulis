import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { TestRepo } from "@tulis/testkit";
import { runCli } from "./run-cli.js";
import {
  firstPage,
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

function checkFlagIds(stdout: string): string[] {
  const flags = firstPage(stdout)["flags"];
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
      expect(run.stdout()).toBe(
        [
          FIX_PAGE,
          "2 fixes, not saved yet",
          "",
          "  Line 5    - You login first.",
          "            + You log in first.",
          "  Line 7    - Then login again.",
          "            + Then log in again.",
          "",
          `  Save them     tulis fix ${FIX_PAGE} --write`,
          `  See the rest  tulis check ${FIX_PAGE}  (1 flag needs a person)`,
          "",
        ].join("\n"),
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
      expect(run.stdout()).toBe(
        [
          FIX_PAGE,
          `2 fixes saved. 1 flag needs a person: tulis check ${FIX_PAGE}`,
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
      expect(run.stdout()).toBe(`${page}\nNothing to fix.\n`);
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
      expect(run.stdout()).toBe(
        `${page}\nNothing to fix. 1 flag needs a person: tulis check ${page}\n`,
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
      expect(changed.stdout()).toContain("1 fix, not saved yet");
      expect(changed.stdout()).not.toContain("Old drift");
      expect(changed.stdout()).toContain(
        "  Save them  tulis fix docs/guides/guide-1.md --write\n",
      );

      const whole = capture(repo.dir);
      expect(await runCli(["fix", guide, "--scope", "file"], whole.io)).toBe(0);
      expect(whole.stdout()).toContain("2 fixes, not saved yet");
      expect(whole.stdout()).toContain("- Old drift: please login again.");
      expect(whole.stdout()).toContain("+ Old drift: please log in again.");
      expect(whole.stdout()).toContain(
        "  Save them  tulis fix docs/guides/guide-1.md --scope file --write\n",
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
        "notes.txt\nNot checked: not a Markdown page.\n",
      );
      expect(readFileSync(join(repo.dir, "notes.txt"), "utf8")).toBe("login\n");
    },
  );

  it(
    "makes the path of a page it did not check safe",
    { timeout: 30_000 },
    async () => {
      // Turns the text after it around, so a name can look like another one.
      const override = String.fromCodePoint(0x202e);
      const repo = await repoForCheck({ [`a${override}b.txt`]: "login\n" });
      repos.push(repo);
      const run = capture(repo.dir);
      expect(await runCli(["fix", `a${override}b.txt`], run.io)).toBe(0);
      expect(run.stdout()).toBe("a?b.txt\nNot checked: not a Markdown page.\n");
    },
  );

  // Windows doesn't allow a colon in a file name.
  it.skipIf(process.platform === "win32").each([
    ["true", ": :error::x.txt"],
    ["", "::error::x.txt"],
  ])(
    "keeps the path of a page it did not check from reading as a command, GITHUB_ACTIONS: %j",
    { timeout: 30_000 },
    async (actions, shown) => {
      const page = "::error::x.txt";
      const repo = await repoForCheck({ [page]: "login\n" });
      repos.push(repo);
      const env = { ...process.env, GITHUB_ACTIONS: actions };
      const run = capture(repo.dir, { env });
      expect(await runCli(["fix", page], run.io)).toBe(0);
      expect(run.stdout()).toBe(
        `${shown}\nNot checked: not a Markdown page.\n`,
      );
    },
  );

  it(
    "bolds the path of a page it did not check, on a terminal",
    { timeout: 30_000 },
    async () => {
      const repo = await repoForCheck({ "notes.txt": "login\n" });
      repos.push(repo);
      const run = capture(repo.dir);
      let written = "";
      const stdout = {
        isTTY: true,
        write: (text: string) => {
          written += text;
        },
      };
      const env = {
        ...process.env,
        // Each of these would turn colour off, whatever machine runs the test.
        NO_COLOR: undefined,
        CI: undefined,
        GITHUB_ACTIONS: undefined,
        TERM: undefined,
      };
      const io = { ...run.io, env, stdout };
      expect(await runCli(["fix", "notes.txt"], io)).toBe(0);
      const esc = String.fromCodePoint(0x1b);
      expect(written).toBe(
        `${esc}[1mnotes.txt${esc}[22m\nNot checked: not a Markdown page.\n`,
      );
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
        "Line 7: tulis-ignore-end has no start, no effect.",
      );
      expect(run.stdout()).toContain("1 fix, not saved yet");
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
      expect(run.stderr()).toContain("find where your branch left main");
      expect(run.stdout()).toContain("1 fix, not saved yet");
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
    expect(none.stderr()).toContain("Which page?");
    expect(none.stdout()).toBe("");

    const format = capture(repo.dir);
    expect(await runCli(["fix", FIX_PAGE, "--format", "yaml"], format.io)).toBe(
      2,
    );
    expect(format.stderr()).toContain("--format");
    expect(format.stdout()).toBe("");
  });

  it("shows help", async () => {
    const run = capture(process.cwd());
    expect(await runCli(["fix", "--help"], run.io)).toBe(0);
    expect(run.stdout().split("\n")).toEqual([
      "tulis fix <page>",
      "",
      "Show fixes for a page",
      "",
      "  --scope <lines>     changed (default) or file",
      "  --write             save the fixes",
      "  --format <format>   text (default) or json",
      "",
    ]);
  });
});
