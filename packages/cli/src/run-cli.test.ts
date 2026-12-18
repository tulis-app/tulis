import { afterEach, describe, expect, it } from "vitest";
import type { TestRepo } from "@tulis/testkit";
import { runCli } from "./run-cli.js";
import { capture, repoWithDocs } from "./test-support.js";

const repos: TestRepo[] = [];
afterEach(() => {
  for (const repo of repos.splice(0)) {
    repo.cleanup();
  }
});

async function makeRepo(
  count?: number,
  extra?: Readonly<Record<string, string>>,
): Promise<TestRepo> {
  const repo = await repoWithDocs(count, extra);
  repos.push(repo);
  return repo;
}

const SUMMARY_LINE =
  /^Tulis read 7 docs from your prod branch, main, as it was 3 days ago\. 7 were read fresh and 0 were reused from the last run\. Took \d+\.\d s \(commit [0-9a-f]{7}\)\.\n$/;

// The summary comes after any "no clear style" sentence, so it is matched loosely.
const REPORT_SUMMARY =
  /^Tulis found \d+ conventions? in 7 docs on main, as it was 3 days ago\. (For \d+ more, your docs are split, so there's no clear style\. )?Took \d+\.\d s \(commit [0-9a-f]{7}\)\.$/;

describe("tulis index", () => {
  it("prints the summary then the history line on stdout", async () => {
    const repo = await makeRepo();
    const run = capture(repo.dir);
    expect(await runCli(["index"], run.io)).toBe(0);
    const [summary = "", history = ""] = run.stdout().split(/(?<=\n)/);
    expect(summary).toMatch(SUMMARY_LINE);
    expect(history).toMatch(/^Tulis read 1 commit of history\. /);
    // A fresh repo has no cache yet, so Pena reports a new cache.
    expect(run.stderr()).toBe(
      "Tulis had nothing saved from an earlier run that it could use, so it read every doc this time.\n",
    );
    expect(run.stderr()).not.toContain("Reading your docs");
  });

  it("shows progress only on a TTY, and clears it before the summary", async () => {
    const repo = await makeRepo();
    const run = capture(repo.dir, { tty: true });
    expect(await runCli(["index"], run.io)).toBe(0);
    const writes = run.stderrWrites();
    expect(run.stderr()).toContain("Reading your docs: ");
    const progressWrites = writes.filter((text) => text.startsWith("\r"));
    expect(progressWrites[progressWrites.length - 1]).toBe("\r\u001b[K");
    const clearAt = writes.lastIndexOf("\r\u001b[K");
    expect(clearAt).toBeGreaterThan(0);
    expect(writes.slice(clearAt + 1).join("")).not.toContain("\r");
    expect(run.stdout().split(/(?<=\n)/)[0]).toMatch(SUMMARY_LINE);
  });

  it("works from a folder inside the repo", async () => {
    const repo = await makeRepo();
    const run = capture(`${repo.dir}/docs`);
    expect(await runCli(["index"], run.io)).toBe(0);
    expect(run.stdout().split(/(?<=\n)/)[0]).toMatch(SUMMARY_LINE);
  });
});

describe("tulis report", () => {
  it("prints Markdown on stdout and the summary last on stderr", async () => {
    const repo = await makeRepo();
    const run = capture(repo.dir);
    expect(await runCli(["report"], run.io)).toBe(0);
    const out = run.stdout();
    expect(out.startsWith("# House style report")).toBe(true);
    expect(out.endsWith("\n")).toBe(true);
    expect(out.endsWith("\n\n")).toBe(false);
    const lines = run.stderr().trimEnd().split("\n");
    expect(lines[lines.length - 1]).toMatch(REPORT_SUMMARY);
    expect(run.stderr()).toContain(
      "Tulis read all your docs on main again: 7 read, 0 reused from the last run.",
    );
  });

  it("clears the progress line before the report summary", async () => {
    const repo = await makeRepo();
    const run = capture(repo.dir, { tty: true });
    expect(await runCli(["report"], run.io)).toBe(0);
    const writes = run.stderrWrites();
    expect(run.stderr()).toContain("Reading your docs: ");
    const clearAt = writes.lastIndexOf("\r\u001b[K");
    expect(clearAt).toBeGreaterThan(0);
    expect(writes.slice(clearAt + 1).join("")).not.toContain("\r");
    expect(writes[writes.length - 1]).toContain("Tulis found ");
  });

  it("prints JSON with --format json and keeps stderr out of stdout", async () => {
    const repo = await makeRepo();
    const run = capture(repo.dir);
    expect(await runCli(["report", "--format", "json"], run.io)).toBe(0);
    const parsed: unknown = JSON.parse(run.stdout());
    expect(parsed).toMatchObject({ schemaVersion: 1 });
    expect(parsed).toHaveProperty("prodCommitDate");
    expect(run.stdout()).not.toContain("Tulis found");
    expect(run.stdout().endsWith("\n")).toBe(true);
    expect(run.stdout().endsWith("\n\n")).toBe(false);
    expect(run.stderr()).toContain("Tulis found ");
  });

  it("prints no refresh line when the index is unchanged", async () => {
    const repo = await makeRepo();
    expect(await runCli(["report"], capture(repo.dir).io)).toBe(0);
    const second = capture(repo.dir);
    expect(await runCli(["report"], second.io)).toBe(0);
    expect(second.stderr()).not.toContain("caught up");
    expect(second.stderr()).not.toContain("again");
    expect(second.stderr().trimEnd().split("\n")).toHaveLength(1);
  });
});
