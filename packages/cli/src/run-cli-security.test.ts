import { afterEach, describe, expect, it } from "vitest";
import type { TestRepo } from "@tulis/testkit";
import { notGitRepoMessage } from "./messages.js";
import { runCli } from "./run-cli.js";
import { PLAIN_STYLE } from "./style.js";
import { capture, repoWithDocs } from "./test-support.js";

const ESC = String.fromCodePoint(0x1b);
const BIDI = String.fromCodePoint(0x202e);

const repos: TestRepo[] = [];
afterEach(() => {
  for (const repo of repos.splice(0)) {
    repo.cleanup();
  }
});

/** Adds a doc under a name only the git index can hold (control characters). */
async function addIndexOnlyDoc(
  repo: TestRepo,
  path: string,
  content: string,
): Promise<void> {
  await repo.git(["config", "core.protectNTFS", "false"]);
  repo.writeFile("blob-source.txt", content);
  const id = (
    await repo.git(["hash-object", "-w", "--", "blob-source.txt"])
  ).trim();
  await repo.git([
    "update-index",
    "--add",
    "--cacheinfo",
    `100644,${id},${path}`,
  ]);
  await repo.git(["commit", "-q", "-m", "hostile"]);
}

describe("hostile names", () => {
  it("shows control and bidi characters in a path as ?", async () => {
    const repo = await repoWithDocs(7, {
      ".tulis/config.yaml": "version: 1\nmaxFileSize: 1KB\n",
    });
    repos.push(repo);
    await addIndexOnlyDoc(
      repo,
      `docs/a${ESC}[31m${BIDI}x.md`,
      `# Big\n\n${"word ".repeat(400)}\n`,
    );
    for (const args of [["index"], ["report"]]) {
      const run = capture(repo.dir);
      expect(await runCli(args, run.io)).toBe(0);
      const all = run.stdout() + run.stderr();
      expect(all).not.toContain(ESC);
      expect(all).not.toContain(BIDI);
      expect(run.stderr()).toContain("Skipped docs/a?[31m?x.md: ");
      expect(run.stderr()).toContain("over the 1 KB limit");
    }
  });

  it("indexes docs named like options as docs", async () => {
    const repo = await repoWithDocs(5, {
      "docs/--version.md": "# Version\n\nSome text here.\n",
      "docs/-h.md": "# Help\n\nSome text here.\n",
    });
    repos.push(repo);
    const run = capture(repo.dir);
    expect(await runCli(["index"], run.io)).toBe(0);
    expect(run.stdout()).toMatch(/^Indexed 7 docs on main in /);
  });
});

describe("hostile words on the command line", () => {
  const red = `${ESC}[31m`;
  const cases: readonly (readonly [string, readonly string[], string])[] = [
    ["an unknown command", [`foo${red}`], 'No command "foo?[31m"'],
    ["an unknown option", ["index", `--x${red}`], 'No option "--x?[31m"'],
    [
      "an invalid --format value",
      ["report", "--format", `x${red}`],
      'not "x?[31m".',
    ],
    ["extra arguments", ["index", `x${red}`], 'got "x?[31m"'],
  ];

  it.each(cases)(
    "%s shows no raw escape character on stderr",
    async (_name, args, shown) => {
      const run = capture(process.cwd());
      expect(await runCli(args, run.io)).toBe(2);
      expect(run.stderr()).not.toContain(ESC);
      expect(run.stderr()).toContain(shown);
      expect(run.stdout()).toBe("");
    },
  );
});

describe("hostile text in errors, with colour on", () => {
  const hostile = `a${ESC}[31m${BIDI}\nb`;
  const colour = {
    tty: true,
    env: {
      ...process.env,
      NO_COLOR: undefined,
      CI: undefined,
      TERM: undefined,
      GITHUB_ACTIONS: undefined,
    },
  };

  it.each<[string, readonly string[]]>([
    ["a command name", [hostile]],
    ["an option name", ["index", `--${hostile}`]],
    ["an option value", ["check", "a.md", "--scope", hostile]],
    ["extra arguments", ["sakura", hostile]],
    ["a path", ["check", `${hostile}.md`]],
    ["a base name", ["check", "docs/guides/guide-1.md", "--base", hostile]],
    ["a check name", ["dismiss", hostile]],
    ["a pair ID", ["variants", "accept", hostile]],
    ["a folder", ["discover", hostile]],
  ])("keeps %s off the screen", { timeout: 60_000 }, async (_what, args) => {
    const repo = await repoWithDocs();
    repos.push(repo);
    const run = capture(repo.dir, colour);
    expect(await runCli(args, run.io)).toBe(2);
    const all = run.stdout() + run.stderr();
    expect(all).not.toContain(ESC);
    expect(all).not.toContain(BIDI);
    expect(run.stderr().trimEnd().split("\n")).toHaveLength(1);
  });

  it("keeps git's own words safe inside the dim line", () => {
    const text = notGitRepoMessage(hostile, {
      ...PLAIN_STYLE,
      dim: (words) => `<${words}>`,
    });
    expect(text).not.toContain(ESC);
    expect(text).not.toContain(BIDI);
    expect(text.split("\n")).toHaveLength(2);
  });

  it("keeps an MDX error off the screen", { timeout: 60_000 }, async () => {
    const repo = await repoWithDocs(5, {
      "docs/bad.mdx": `# Bad\n\n<a ${ESC}${BIDI}>\n`,
    });
    repos.push(repo);
    for (const args of [["index"], ["check", "docs/bad.mdx"]]) {
      const run = capture(repo.dir, colour);
      expect(await runCli(args, run.io)).toBe(0);
      const all = run.stdout() + run.stderr();
      // The escape codes left are the ones Tulis writes itself.
      expect(all).not.toContain(`${ESC}>`);
      expect(all).not.toContain(BIDI);
      expect(all).toContain("docs/bad.mdx");
    }
  });

  it("cuts a very long value short", async () => {
    const long = "x".repeat(5000);
    for (const args of [[long], ["index", `--${long}`], ["stats", long]]) {
      const run = capture(process.cwd());
      expect(await runCli(args, run.io)).toBe(2);
      expect(run.stderr().length).toBeLessThan(450);
    }
  });

  it("starts no line with a log command in GitHub Actions", async () => {
    const value = "a##[error]b\n::error::c";
    for (const args of [[value], ["stats", value], ["check", `${value}.md`]]) {
      const run = capture(process.cwd(), {
        env: { ...process.env, GITHUB_ACTIONS: "true" },
      });
      expect(await runCli(args, run.io)).toBe(2);
      expect(run.stdout()).toBe("");
      for (const line of run.stderr().split("\n")) {
        expect(line.trimStart().startsWith("::")).toBe(false);
        // This older form is read anywhere in a line.
        expect(line).not.toContain("##[");
      }
    }
  });
});
