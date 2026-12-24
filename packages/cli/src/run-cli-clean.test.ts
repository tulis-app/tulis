import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createTestRepo, type TestRepo } from "@tulis/testkit";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { runCli } from "./run-cli.js";
import { capture } from "./test-support.js";

const T = { timeout: 30_000 };
let repo: TestRepo;
let outside: string;

beforeAll(async () => {
  repo = await createTestRepo();
  await repo.commit({ message: "docs", files: { "a.md": "A." } });
  outside = mkdtempSync(join(tmpdir(), "tulis-clean-"));
}, 30_000);

afterAll(() => {
  repo.cleanup();
  rmSync(outside, { recursive: true, force: true });
});

function saved(...path: string[]): string {
  return join(repo.dir, ".git", "tulis", ...path);
}

function plantCache(): void {
  mkdirSync(saved("cache"), { recursive: true });
  writeFileSync(saved("cache", "key.json"), "{}");
}

function plantStats(): void {
  mkdirSync(saved(), { recursive: true });
  writeFileSync(saved("stats.json"), "not parsed");
}

beforeEach(() => {
  rmSync(saved(), { recursive: true, force: true });
});

async function tulis(args: readonly string[], cwd: string = repo.dir) {
  const run = capture(cwd);
  const code = await runCli([...args], run.io);
  return { code, stdout: run.stdout(), stderr: run.stderr() };
}

function printed(line: string) {
  return { code: 0, stdout: `${line}\n`, stderr: "" };
}

describe("tulis clean", () => {
  it("removes a temp file that a stopped run left behind", T, async () => {
    mkdirSync(saved(), { recursive: true });
    writeFileSync(saved(".tulis-write-0123456789abcdef.tmp"), "words");
    expect(await tulis(["clean"])).toEqual(printed("Cleared the cache."));
    expect(existsSync(saved())).toBe(false);
  });

  it("clears the cache and keeps the stats unchanged", T, async () => {
    plantCache();
    plantStats();
    expect(await tulis(["clean"])).toEqual(
      printed("Cleared the cache. Your stats are kept."),
    );
    expect(existsSync(saved("cache"))).toBe(false);
    expect(await tulis(["clean"])).toEqual(
      printed("Nothing to clear. Your stats are kept."),
    );
    expect(await tulis(["init"])).toMatchObject({ code: 0 });
    expect(readFileSync(saved("stats.json"), "utf8")).toBe("not parsed");
  });

  it.each([
    ["both", true, true, "Cleared the cache and your stats."],
    ["the cache", true, false, "Cleared the cache."],
    ["the stats", false, true, "Cleared your stats."],
    ["neither", false, false, "Nothing to clear."],
  ])("--all with %s", T, async (_name, cache, stats, message) => {
    if (cache) plantCache();
    if (stats) plantStats();
    expect(await tulis(["clean", "--all"])).toEqual(printed(message));
    expect(existsSync(saved())).toBe(false);
  });

  it.each([
    ["Cleared the cache.", true],
    ["Nothing to clear.", false],
  ])("says %s with no stats", T, async (message, cache) => {
    if (cache) plantCache();
    expect(await tulis(["clean"])).toEqual(printed(message));
  });

  it("works when the team files are broken", T, async () => {
    mkdirSync(join(repo.dir, ".tulis"), { recursive: true });
    writeFileSync(join(repo.dir, ".tulis", "config.yaml"), "a: [\n");
    writeFileSync(join(repo.dir, ".tulis", "variants.yaml"), "a: [\n");
    plantCache();
    try {
      expect(await tulis(["clean"])).toEqual(printed("Cleared the cache."));
    } finally {
      rmSync(join(repo.dir, ".tulis"), { recursive: true, force: true });
    }
  });

  it("refuses a linked folder and leaves its target alone", T, async () => {
    writeFileSync(join(outside, "stats.json"), "keep");
    symlinkSync(outside, saved(), "junction");
    expect(await tulis(["clean", "--all"])).toEqual({
      code: 2,
      stdout: "",
      stderr:
        "Unexpected error: A folder or file in the cache location is a link or not a real folder.\n",
    });
    expect(readFileSync(join(outside, "stats.json"), "utf8")).toBe("keep");
  });

  it("needs a git repo", T, async () => {
    const { code, stderr } = await tulis(["clean"], outside);
    expect(code).toBe(2);
    expect(stderr).toContain("Not a git repo.");
  });

  it.each([
    [["init", "x"], 'tulis init takes no arguments, but got "x".'],
    [["clean", "x"], 'tulis clean takes no arguments, but got "x".'],
    [["clean", "--al"], 'No option "--al". Did you mean --all?'],
  ])("explains %j and clears nothing", T, async (args, message) => {
    plantCache();
    expect(await tulis(args)).toEqual({
      code: 2,
      stdout: "",
      stderr: `${message}\n`,
    });
    expect(existsSync(saved("cache"))).toBe(true);
  });
});
