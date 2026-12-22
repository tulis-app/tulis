import { execFileSync } from "node:child_process";
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { createTestRepo, type TestRepo } from "@tulis/testkit";
import { afterEach, describe, expect, it } from "vitest";
import { runCli } from "./run-cli.js";
import { capture, checkPageText, repoForCheck } from "./test-support.js";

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

const GUIDE = "docs/guides/guide-1.md";
const VARIANTS =
  'version: 1\ngroups:\n  - id: sign-in\n    kind: synonym\n    variants: ["log in", "login"]\n';

/** Guide 1 as edited on the branch: one new "login" on line 9. */
function editedGuide(): string {
  return checkPageText("log in", [
    "Old drift: please login again.",
    "",
    "Then login to the app.",
    "",
  ]);
}

/** The prod docs of `repoForCheck`, with `editors` earlier commits that changed "login" to "log in". */
async function repoWithHistory(editors: number): Promise<TestRepo> {
  const repo = await createTestRepo();
  const docs: Record<string, string> = {};
  for (let i = 1; i <= 8; i++) {
    const page = checkPageText(
      i <= editors ? "login" : "log in",
      i === 1 ? ["Old drift: please login again.", ""] : [],
    );
    docs[`docs/guides/guide-${String(i)}.md`] = page;
  }
  await repo.commit({
    message: "prod docs",
    files: { ".tulis/variants.yaml": VARIANTS, ...docs },
    date: new Date("2026-01-01T12:00:00Z"),
  });
  for (let i = 1; i <= editors; i++) {
    await repo.commit({
      message: `fix ${String(i)}`,
      files: {
        [`docs/guides/guide-${String(i)}.md`]: checkPageText(
          "log in",
          i === 1 ? ["Old drift: please login again.", ""] : [],
        ),
      },
      date: new Date(Date.UTC(2026, 0, 1 + i, 12)),
    });
  }
  repos.push(repo);
  await repo.createBranch("work");
  await repo.checkout("work");
  return repo;
}

async function editGuide(repo: TestRepo): Promise<void> {
  await repo.commit({
    message: "edit",
    files: { [GUIDE]: editedGuide() },
    date: new Date("2026-02-01T12:00:00Z"),
  });
}

async function plainRepo(): Promise<TestRepo> {
  const repo = await repoForCheck();
  repos.push(repo);
  return repo;
}

async function runIndex(dir: string): Promise<void> {
  expect(await runCli(["index"], capture(dir).io)).toBe(0);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function firstFlag(text: string): Record<string, unknown> {
  const parsed: unknown = JSON.parse(text);
  if (!isRecord(parsed) || !Array.isArray(parsed["flags"])) {
    throw new Error("expected flags");
  }
  const flag: unknown = parsed["flags"][0];
  if (!isRecord(flag)) {
    throw new Error("expected a flag");
  }
  return flag;
}

async function jsonFlag(
  dir: string,
  scope = "changed",
): Promise<Record<string, unknown>> {
  const run = capture(dir);
  const code = await runCli(
    ["check", GUIDE, "--scope", scope, "--format", "json"],
    run.io,
  );
  expect(code).toBe(0);
  return firstFlag(run.stdout());
}

async function confidenceOf(dir: string, scope = "changed"): Promise<number> {
  const value = (await jsonFlag(dir, scope))["confidence"];
  if (typeof value !== "number") {
    throw new Error("expected a number");
  }
  return value;
}

async function textOf(dir: string): Promise<string> {
  const run = capture(dir);
  expect(await runCli(["check", GUIDE], run.io)).toBe(0);
  return run.stdout();
}

/** Every file under a folder, as relative paths with forward slashes. */
function listFiles(folder: string, prefix = ""): string[] {
  const names: string[] = [];
  for (const entry of readdirSync(folder, { withFileTypes: true })) {
    const path = prefix === "" ? entry.name : `${prefix}/${entry.name}`;
    if (entry.isDirectory()) {
      names.push(...listFiles(join(folder, entry.name), path));
    } else {
      names.push(path);
    }
  }
  return names.sort();
}

function historyFile(dir: string): string {
  return join(dir, ".git", "tulis", "cache", "history.json");
}

describe("tulis check: how sure", () => {
  it(
    "gives each flag a score with at most 2 decimals and a level, and a How sure line",
    { timeout: 30_000 },
    async () => {
      const repo = await plainRepo();
      await editGuide(repo);
      const flag = await jsonFlag(repo.dir);
      const score = flag["confidence"];
      expect(typeof score).toBe("number");
      expect(Number(String(score))).toBe(Math.round(Number(score) * 100) / 100);
      expect(["strong", "hint"]).toContain(flag["level"]);
      const keys = Object.keys(flag);
      expect(
        keys.slice(keys.indexOf("expected"), keys.indexOf("expected") + 4),
      ).toEqual(["expected", "teamChoice", "confidence", "level"]);

      const text = await textOf(repo.dir);
      const lines = text.split("\n");
      const how = lines.findIndex((line) => line.startsWith("   How sure:"));
      const why = lines.findIndex((line) => line.startsWith("   Why:"));
      expect(how).toBeGreaterThan(0);
      expect(how).toBeLessThan(why);
      expect(lines[how]).toMatch(/^ {3}How sure: {5}(Strong|Hint)$/);
    },
  );

  it(
    "raises the score and names the edit when editors changed login to log in",
    { timeout: 60_000 },
    async () => {
      const history = await repoWithHistory(4);
      await editGuide(history);
      // No `tulis index` yet, so no stored history: the same repo, without the evidence.
      const base = await confidenceOf(history.dir);
      expect(await textOf(history.dir)).not.toContain("Editors changed");
      await runIndex(history.dir);
      const higher = await confidenceOf(history.dir);
      expect(higher).toBeGreaterThan(base);

      const text = await textOf(history.dir);
      expect(text).toMatch(
        / {3}How sure: {5}(Strong|Hint)\. Editors changed "login" to "log in" in 4 commits\.\n/,
      );
    },
  );

  it("says 1 commit for one commit", { timeout: 30_000 }, async () => {
    const repo = await repoWithHistory(1);
    await editGuide(repo);
    await runIndex(repo.dir);
    expect(await textOf(repo.dir)).toContain(
      'Editors changed "login" to "log in" in 1 commit.\n',
    );
  });

  it("ignores a damaged history file", { timeout: 60_000 }, async () => {
    const repo = await repoWithHistory(4);
    await editGuide(repo);
    await runIndex(repo.dir);
    const withHistory = await confidenceOf(repo.dir);
    writeFileSync(historyFile(repo.dir), "{ not json");
    const run = capture(repo.dir);
    expect(await runCli(["check", GUIDE, "--format", "json"], run.io)).toBe(0);
    expect(run.stderr()).toBe("");
    const damaged = Number(firstFlag(run.stdout())["confidence"]);
    expect(damaged).toBeLessThan(withHistory);
    expect(await textOf(repo.dir)).not.toContain("Editors changed");
  });

  it(
    "ignores stored history made with other doc settings",
    { timeout: 60_000 },
    async () => {
      const repo = await repoWithHistory(4);
      await editGuide(repo);
      const base = await confidenceOf(repo.dir);
      await runIndex(repo.dir);
      expect(await confidenceOf(repo.dir)).toBeGreaterThan(base);
      // A different doc selection: the stored evidence no longer applies.
      mkdirSync(join(repo.dir, ".tulis"), { recursive: true });
      writeFileSync(
        join(repo.dir, ".tulis", "config.yaml"),
        'version: 1\nexclude:\n  - "docs/other/**"\n',
      );
      expect(await confidenceOf(repo.dir)).toBe(base);
      expect(await textOf(repo.dir)).not.toContain("Editors changed");
    },
  );

  it("writes nothing to the cache", { timeout: 60_000 }, async () => {
    const repo = await repoWithHistory(4);
    await editGuide(repo);
    await runIndex(repo.dir);
    // The first check may save the page's prod copy; the next ones must not change anything.
    await textOf(repo.dir);
    const cache = join(repo.dir, ".git", "tulis");
    const before = listFiles(cache);
    const historyBefore = readFileSync(historyFile(repo.dir), "utf8");
    await textOf(repo.dir);
    await jsonFlag(repo.dir);
    expect(listFiles(cache)).toEqual(before);
    expect(readFileSync(historyFile(repo.dir), "utf8")).toBe(historyBefore);
  });

  it(
    "does not run the history pass when no history was stored",
    { timeout: 30_000 },
    async () => {
      const repo = await repoWithHistory(4);
      await editGuide(repo);
      await textOf(repo.dir);
      expect(listFiles(join(repo.dir, ".git", "tulis"))).not.toContain(
        "cache/history.json",
      );
    },
  );

  it(
    "gives no history input in a shallow clone, even with an old history file",
    { timeout: 60_000 },
    async () => {
      const source = await repoWithHistory(4);
      await runIndex(source.dir);
      const parent = mkdtempSync(join(tmpdir(), "tulis-shallow-check-"));
      folders.push(parent);
      const clone = (name: string, depth: readonly string[]): string => {
        const target = join(parent, name);
        execFileSync(
          "git",
          [
            "clone",
            "--quiet",
            ...depth,
            "--branch=main",
            "--",
            pathToFileURL(source.dir).href,
            target,
          ],
          { stdio: "ignore" },
        );
        return target;
      };
      /** Gives a clone the cache files `tulis index` stored in the source repo. */
      const seed = (dir: string): void => {
        mkdirSync(join(dir, ".git", "tulis", "cache"), { recursive: true });
        for (const name of ["key.json", "history.json"]) {
          copyFileSync(
            join(source.dir, ".git", "tulis", "cache", name),
            join(dir, ".git", "tulis", "cache", name),
          );
        }
      };
      const fullPlain = clone("full-plain", []);
      const fullSeeded = clone("full-seeded", []);
      const shallowPlain = clone("shallow-plain", ["--depth=1"]);
      const shallowSeeded = clone("shallow-seeded", ["--depth=1"]);
      seed(fullSeeded);
      seed(shallowSeeded);

      // The same old "login" line is checked in each clone (whole page).
      // Control: a full clone does use the stored history.
      expect(await confidenceOf(fullSeeded, "file")).toBeGreaterThan(
        await confidenceOf(fullPlain, "file"),
      );
      expect(await confidenceOf(shallowSeeded, "file")).toBe(
        await confidenceOf(shallowPlain, "file"),
      );
      const text = capture(shallowSeeded);
      expect(await runCli(["check", GUIDE, "--scope", "file"], text.io)).toBe(
        0,
      );
      expect(text.stdout()).not.toContain("Editors changed");
    },
  );
});
