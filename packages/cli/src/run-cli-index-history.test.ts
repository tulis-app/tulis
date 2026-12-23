import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import type { TestRepo } from "@tulis/testkit";
import { afterEach, describe, expect, it, vi } from "vitest";
import { runCli } from "./run-cli.js";
import { capture, repoWithDocs } from "./test-support.js";

const stub: { failWith: unknown } = vi.hoisted(() => ({
  failWith: undefined,
}));

vi.mock("@tulis/pena", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@tulis/pena")>();
  return {
    ...actual,
    runHistoryPass: (
      options: Parameters<typeof actual.runHistoryPass>[0],
    ): ReturnType<typeof actual.runHistoryPass> => {
      if (stub.failWith !== undefined) {
        return Promise.reject(
          stub.failWith instanceof Error
            ? stub.failWith
            : new Error("unexpected"),
        );
      }
      return actual.runHistoryPass(options);
    },
  };
});

const repos: TestRepo[] = [];
const folders: string[] = [];
afterEach(() => {
  stub.failWith = undefined;
  for (const repo of repos.splice(0)) {
    repo.cleanup();
  }
  for (const folder of folders.splice(0)) {
    rmSync(folder, { recursive: true, force: true });
  }
});

async function makeRepo(): Promise<TestRepo> {
  const repo = await repoWithDocs(7);
  repos.push(repo);
  return repo;
}

const HISTORY_LINE = "  Edits   1 commit";

describe("tulis index history line", () => {
  it(
    "prints the summary with the history on stdout",
    { timeout: 30_000 },
    async () => {
      const repo = await makeRepo();
      const run = capture(repo.dir);
      expect(await runCli(["index"], run.io)).toBe(0);
      const lines = run.stdout().trimEnd().split("\n");
      expect(lines).toHaveLength(5);
      expect(lines[0]).toMatch(/^Indexed 7 docs on main in \d+\.\d s$/);
      expect(lines[1]).toBe("");
      expect(lines[2]).toMatch(/^ {2}Commit {2}[0-9a-f]{7}, /);
      expect(lines[3]).toBe("  Read    7 docs");
      expect(lines[4]).toBe(HISTORY_LINE);
      expect(run.stderr()).toBe("");
    },
  );

  it(
    "says the history is up to date on the second run",
    { timeout: 30_000 },
    async () => {
      const repo = await makeRepo();
      expect(await runCli(["index"], capture(repo.dir).io)).toBe(0);
      const second = capture(repo.dir);
      expect(await runCli(["index"], second.io)).toBe(0);
      const lines = second.stdout().trimEnd().split("\n");
      expect(lines[4]).toBe("  Edits   up to date");
    },
  );

  it(
    "says why a shallow clone's edits are not read",
    { timeout: 30_000 },
    async () => {
      const repo = await makeRepo();
      const parent = mkdtempSync(join(tmpdir(), "tulis-shallow-"));
      folders.push(parent);
      const clone = join(parent, "clone");
      execFileSync(
        "git",
        [
          "clone",
          "--quiet",
          "--depth=1",
          "--",
          pathToFileURL(repo.dir).href,
          clone,
        ],
        { stdio: "ignore" },
      );
      const run = capture(clone);
      expect(await runCli(["index"], run.io)).toBe(0);
      expect(run.stdout()).toContain(
        "  Edits   not read, this is a shallow clone. To include them: git fetch --unshallow\n",
      );
      expect(run.stderr()).not.toContain("shallow");
    },
  );

  it(
    "warns and still exits 0 when the pass fails",
    { timeout: 30_000 },
    async () => {
      const repo = await makeRepo();
      stub.failWith = new Error("The cache is locked.");
      const run = capture(repo.dir);
      expect(await runCli(["index"], run.io)).toBe(0);
      expect(run.stdout()).toContain(
        "  Edits   not read (The cache is locked). The index is saved.\n",
      );
    },
  );

  it(
    "keeps a failure's text from reading as a command in GitHub Actions",
    { timeout: 30_000 },
    async () => {
      const repo = await makeRepo();
      stub.failWith = new Error("##[error]Locked.");
      const env = { ...process.env, GITHUB_ACTIONS: "true" };
      const run = capture(repo.dir, { env });
      expect(await runCli(["index"], run.io)).toBe(0);
      expect(run.stdout()).toContain("  Edits   not read (## [error]Locked)");
      expect(run.stdout()).not.toContain("##[");
    },
  );

  it(
    "prints an error message with an escape and a newline on one line",
    { timeout: 30_000 },
    async () => {
      const repo = await makeRepo();
      stub.failWith = new Error("bad\u001b[31m\nred");
      const run = capture(repo.dir);
      expect(await runCli(["index"], run.io)).toBe(0);
      const line = run
        .stdout()
        .split("\n")
        .filter((text) => text.includes("not read ("));
      expect(line).toHaveLength(1);
      expect(line[0]).not.toContain("\u001b");
    },
  );

  it(
    "shows a status line on a TTY and clears it, and none otherwise",
    { timeout: 30_000 },
    async () => {
      const repo = await makeRepo();
      const tty = capture(repo.dir, { tty: true });
      expect(await runCli(["index"], tty.io)).toBe(0);
      const writes = tty.stderrWrites();
      const shownAt = writes.findIndex((text) =>
        text.includes("Reading past edits"),
      );
      expect(shownAt).toBeGreaterThan(0);
      expect(writes[writes.length - 1]).toBe("\r\u001b[K");

      const plain = capture(repo.dir);
      expect(await runCli(["index"], plain.io)).toBe(0);
      expect(plain.stderr()).not.toContain("Reading past");
    },
  );

  it(
    "clears the status line when the pass fails",
    { timeout: 30_000 },
    async () => {
      const repo = await makeRepo();
      stub.failWith = new Error("The cache is locked.");
      const tty = capture(repo.dir, { tty: true });
      expect(await runCli(["index"], tty.io)).toBe(0);
      const writes = tty.stderrWrites();
      const shownAt = writes.findIndex((text) =>
        text.includes("Reading past edits"),
      );
      const clearedAt = writes.indexOf("\r\u001b[K", shownAt);
      expect(shownAt).toBeGreaterThan(0);
      expect(clearedAt).toBeGreaterThan(shownAt);
    },
  );

  it(
    "does not run the pass for check or report",
    { timeout: 30_000 },
    async () => {
      const repo = await makeRepo();
      const run = capture(repo.dir);
      expect(await runCli(["report"], run.io)).toBe(0);
      expect(run.stdout()).not.toContain("Edits   ");
      expect(run.stderr()).not.toContain("history");
    },
  );
});
