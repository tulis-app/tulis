import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createTestRepo, type TestRepo } from "@tulis/testkit";
import { afterEach, describe, expect, it } from "vitest";
import { runCli } from "./run-cli.js";
import { capture, COMMIT_DATE, repoWithDocs } from "./test-support.js";

const repos: TestRepo[] = [];
const folders: string[] = [];
afterEach(() => {
  for (const repo of repos.splice(0)) {
    repo.cleanup();
  }
  for (const folder of folders.splice(0)) {
    rmSync(folder, { recursive: true, force: true });
  }
});

describe("could not run", () => {
  it("says so when the folder is not a git repo", async () => {
    const folder = mkdtempSync(join(tmpdir(), "tulis-cli-"));
    folders.push(folder);
    const run = capture(folder);
    expect(await runCli(["index"], run.io)).toBe(2);
    expect(run.stdout()).toBe("");
    expect(run.stderr()).toContain(
      "Not a git repo. Run Tulis inside your docs repo.\n",
    );
    expect(run.stderr()).toContain("\ngit: fatal: ");
  });

  it("dims git's own words on a terminal", async () => {
    const folder = mkdtempSync(join(tmpdir(), "tulis-cli-"));
    folders.push(folder);
    const env = {
      ...process.env,
      // Each of these would turn colour off, whatever machine runs the test.
      NO_COLOR: undefined,
      CI: undefined,
      GITHUB_ACTIONS: undefined,
      TERM: undefined,
    };
    const run = capture(folder, { tty: true, env });
    expect(await runCli(["index"], run.io)).toBe(2);
    const [first = "", second = ""] = run.stderr().split("\n");
    expect(first).toBe("Not a git repo. Run Tulis inside your docs repo.");
    const esc = String.fromCodePoint(0x1b);
    expect(second.startsWith(`${esc}[2mgit: fatal: `)).toBe(true);
    expect(second.endsWith(`${esc}[22m`)).toBe(true);
  });

  it("says so when the folder is missing, before git runs", async () => {
    const folder = mkdtempSync(join(tmpdir(), "tulis-cli-"));
    folders.push(folder);
    // PATH has no git: if git were looked up, the message would be about git.
    const run = capture(join(folder, "gone"), { env: { PATH: "" } });
    expect(await runCli(["index"], run.io)).toBe(2);
    expect(run.stdout()).toBe("");
    expect(run.stderr()).toBe(
      "Can't open the current folder. It may have been moved or deleted.\n",
    );
  });

  it("treats an unreadable current folder and a plain file as missing", async () => {
    const folder = mkdtempSync(join(tmpdir(), "tulis-cli-"));
    folders.push(folder);
    const file = join(folder, "file.txt");
    writeFileSync(file, "x");
    for (const cwd of ["", file]) {
      const run = capture(cwd, { env: { PATH: "" } });
      expect(await runCli(["report"], run.io)).toBe(2);
      expect(run.stderr()).toContain("Can't open the current folder.");
    }
  });

  it("says when git is missing", async () => {
    const folder = mkdtempSync(join(tmpdir(), "tulis-cli-"));
    folders.push(folder);
    const run = capture(folder, { env: { PATH: "" } });
    expect(await runCli(["index"], run.io)).toBe(2);
    expect(run.stdout()).toBe("");
    expect(
      run
        .stderr()
        .split("\n")
        .filter((line) => line !== ""),
    ).toHaveLength(1);
  });

  it("names the refs tried when there is no prod branch", async () => {
    const repo = await createTestRepo({ branch: "dev" });
    repos.push(repo);
    await repo.commit({
      message: "docs",
      files: { "docs/a.md": "# A\n" },
      date: COMMIT_DATE,
    });
    const run = capture(repo.dir);
    expect(await runCli(["index"], run.io)).toBe(2);
    expect(run.stdout()).toBe("");
    expect(run.stderr()).toBe(
      "Can't find your prod branch, main. Run git fetch origin main, or set prodBranch in .tulis/config.yaml.\n",
    );
  });

  it("prints one unexpected-problem line and no stack when something throws", async () => {
    const repo = await repoWithDocs();
    repos.push(repo);
    const run = capture(repo.dir);
    const io = {
      ...run.io,
      stdout: {
        write(): never {
          throw new Error("disk is full");
        },
      },
    };
    expect(await runCli(["index"], io)).toBe(2);
    expect(run.stderr()).toContain("Unexpected error: disk is full\n");
    expect(run.stderr()).not.toContain("    at ");
  });
});
