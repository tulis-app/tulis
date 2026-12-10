import { symlinkSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createTestRepo, type TestRepo } from "@tulis/testkit";
import { runCli } from "./run-cli.js";
import { capture, checkPageText, repoForCheck } from "./test-support.js";

const ESC = String.fromCodePoint(0x1b);
// File links need admin rights on Windows, and file names with ESC are not
// allowed there.
const isWindows = process.platform === "win32";

const repos: TestRepo[] = [];
afterEach(() => {
  for (const repo of repos.splice(0)) {
    repo.cleanup();
  }
});

async function checkRepo(
  extra: Readonly<Record<string, string>> = {},
): Promise<TestRepo> {
  const repo = await repoForCheck(extra);
  repos.push(repo);
  return repo;
}

describe("tulis check: paths", () => {
  it("refuses a page outside the repo, by relative and absolute path", async () => {
    const repo = await checkRepo();
    const outside = await createTestRepo();
    repos.push(outside);
    outside.writeFile("outside.md", "# Outside\n");

    const relative = capture(join(repo.dir, "docs"));
    expect(await runCli(["check", "../../outside.md"], relative.io)).toBe(2);
    expect(relative.stderr()).toContain("outside");
    expect(relative.stdout()).toBe("");

    const absolute = capture(repo.dir);
    expect(
      await runCli(["check", join(outside.dir, "outside.md")], absolute.io),
    ).toBe(2);
    expect(absolute.stderr()).toContain("outside");
    expect(absolute.stdout()).toBe("");
  });

  it.skipIf(isWindows)(
    "refuses a link to a file outside the repo and a link to a file inside it",
    async () => {
      const repo = await checkRepo();
      const outside = await createTestRepo();
      repos.push(outside);
      outside.writeFile("secret.md", "# Secret\n");
      symlinkSync(
        join(outside.dir, "secret.md"),
        join(repo.dir, "docs", "out-link.md"),
      );
      symlinkSync(
        join(repo.dir, "docs", "guides", "guide-2.md"),
        join(repo.dir, "docs", "in-link.md"),
      );
      for (const link of ["docs/out-link.md", "docs/in-link.md"]) {
        const run = capture(repo.dir);
        expect(await runCli(["check", link], run.io)).toBe(2);
        expect(run.stderr()).toContain("link");
        expect(run.stdout()).toBe("");
      }
    },
  );

  it("checks a page named --scope.md when given after --", async () => {
    const repo = await checkRepo();
    await repo.commit({
      message: "odd name",
      files: { "docs/guides/--scope.md": checkPageText("login") },
    });
    const run = capture(join(repo.dir, "docs", "guides"));
    expect(await runCli(["check", "--", "--scope.md"], run.io)).toBe(0);
    expect(run.stdout()).toContain("Tulis checked docs/guides/--scope.md");
    expect(run.stdout()).toContain("Line 5:");
  });
});

describe("tulis check: text from the repo", () => {
  it("prints no raw ESC for evidence text that holds one", async () => {
    const files: Record<string, string> = {};
    for (let i = 2; i <= 8; i++) {
      files[`docs/guides/guide-${String(i)}.md`] =
        `# Set up the agent\n\n## Next steps\n\nYou log in${ESC}[31m first.\n`;
    }
    const repo = await checkRepo(files);
    await repo.commit({
      message: "new page",
      files: { "docs/guides/fresh.md": checkPageText("login") },
    });
    for (const format of ["text", "json"]) {
      const run = capture(repo.dir);
      expect(
        await runCli(
          ["check", "docs/guides/fresh.md", "--format", format],
          run.io,
        ),
      ).toBe(0);
      expect(run.stdout()).toContain("first.");
      expect(run.stdout()).not.toContain(ESC);
      expect(run.stderr()).not.toContain(ESC);
    }
  });

  it.skipIf(isWindows)(
    "refuses a page name with ESC and prints it without the raw character",
    async () => {
      const repo = await checkRepo();
      const name = `docs/guides/a${ESC}[31mb.md`;
      await repo.commit({
        message: "hostile",
        files: { [name]: checkPageText("login") },
      });
      const run = capture(repo.dir);
      expect(await runCli(["check", name], run.io)).toBe(2);
      expect(run.stderr()).toContain("a?[31mb.md");
      expect(run.stderr()).not.toContain(ESC);
      expect(run.stdout()).toBe("");
    },
  );
});
