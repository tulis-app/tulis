import { afterEach, describe, expect, it } from "vitest";
import type { TestRepo } from "@tulis/testkit";
import { runCli } from "./run-cli.js";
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
      expect(run.stderr()).toContain(
        "Tulis skipped docs/a?[31m?x.md because it's ",
      );
      expect(run.stderr()).toContain("and the limit is 1 KB.");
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
    expect(run.stdout()).toMatch(
      /^Tulis read 7 docs from your prod branch, main,/,
    );
  });
});

describe("hostile words on the command line", () => {
  const red = `${ESC}[31m`;
  const cases: readonly (readonly [string, readonly string[], string])[] = [
    ["an unknown command", [`foo${red}`], 'called "foo?[31m"'],
    ["an unknown option", ["index", `--x${red}`], 'option "--x?[31m"'],
    [
      "an invalid --format value",
      ["report", "--format", `x${red}`],
      '"x?[31m" isn\'t a choice',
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
