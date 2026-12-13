import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { TestRepo } from "@tulis/testkit";
import { afterEach, describe, expect, it } from "vitest";
import { prepareDemoRepo } from "./demo-repo.ts";
import { createStandInCorpus } from "./test-support.ts";

const repos: TestRepo[] = [];
const roots: string[] = [];

function makeFolder(prefix: string): string {
  const folder = realpathSync.native(mkdtempSync(join(tmpdir(), prefix)));
  roots.push(folder);
  return folder;
}

/** An outside folder with a file that must never be touched. */
function makeOutside(): { dir: string; victim: string } {
  const dir = makeFolder("tulis-demo-outside-");
  const victim = join(dir, "victim.txt");
  writeFileSync(victim, "keep me");
  return { dir, victim };
}

async function run(root: string): Promise<void> {
  const { repo } = await createStandInCorpus();
  repos.push(repo);
  await prepareDemoRepo({
    repoRoot: root,
    corpusDir: repo.dir,
    pageText: "# Demo\n",
  });
}

afterEach(() => {
  for (const repo of repos.splice(0)) {
    repo.cleanup();
  }
  for (const folder of roots.splice(0)) {
    rmSync(folder, { recursive: true, force: true });
  }
});

describe("demo folder safety", () => {
  it("control: a link at .cache/demo reaches the outside folder", async () => {
    const root = makeFolder("tulis-demo-root-");
    const outside = makeOutside();
    mkdirSync(join(root, ".cache"));
    symlinkSync(outside.dir, join(root, ".cache", "demo"), "junction");
    // Without the check, deleting through the link would remove outside data.
    await rm(join(root, ".cache", "demo", "victim.txt"));
    expect(existsSync(outside.victim)).toBe(false);
  });

  it("refuses a symlinked .cache/demo and leaves the outside folder alone", async () => {
    const root = makeFolder("tulis-demo-root-");
    const outside = makeOutside();
    mkdirSync(join(root, ".cache"));
    symlinkSync(outside.dir, join(root, ".cache", "demo"), "junction");
    await expect(run(root)).rejects.toThrow(/not a real folder/);
    expect(readFileSync(outside.victim, "utf8")).toBe("keep me");
    expect(existsSync(join(outside.dir, "gitlab"))).toBe(false);
  }, 30_000);

  it("refuses a symlinked .cache/demo/gitlab and leaves the outside folder alone", async () => {
    const root = makeFolder("tulis-demo-root-");
    const outside = makeOutside();
    mkdirSync(join(root, ".cache", "demo"), { recursive: true });
    symlinkSync(
      outside.dir,
      join(root, ".cache", "demo", "gitlab"),
      "junction",
    );
    await expect(run(root)).rejects.toThrow(/not a real folder/);
    expect(readFileSync(outside.victim, "utf8")).toBe("keep me");
    expect(existsSync(join(outside.dir, ".git"))).toBe(false);
    expect(existsSync(join(outside.dir, ".tulis"))).toBe(false);
  }, 30_000);

  it("refuses a symlinked .cache and leaves the outside folder alone", async () => {
    const root = makeFolder("tulis-demo-root-");
    const outside = makeOutside();
    symlinkSync(outside.dir, join(root, ".cache"), "junction");
    await expect(run(root)).rejects.toThrow(/not a real folder/);
    expect(readFileSync(outside.victim, "utf8")).toBe("keep me");
    expect(existsSync(join(outside.dir, "demo"))).toBe(false);
  }, 30_000);

  it("refuses a file where the demo folder should be", async () => {
    const root = makeFolder("tulis-demo-root-");
    mkdirSync(join(root, ".cache", "demo"), { recursive: true });
    const file = join(root, ".cache", "demo", "gitlab");
    writeFileSync(file, "not a folder");
    await expect(run(root)).rejects.toThrow(/not a real folder/);
    expect(readFileSync(file, "utf8")).toBe("not a folder");
  }, 30_000);
});
