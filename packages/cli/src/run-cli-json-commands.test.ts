import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createTestRepo, type TestRepo } from "@tulis/testkit";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { runCli } from "./run-cli.js";
import { capture, COMMIT_DATE, savePendingList } from "./test-support.js";
import { readCliVersion } from "./version.js";

/** A slow test machine can need many times the few seconds these take. */
const T = { timeout: 90_000 };
const PAGE = "docs/guides/new-page.md";

/**
 * Every command with JSON output, with arguments that succeed on the shared
 * repo. They run in this order, so init comes last: it adds a settings file.
 */
const RUNS: readonly (readonly [string, readonly string[]])[] = [
  ["check", [PAGE]],
  ["fix", [PAGE]],
  ["report", []],
  ["dismiss", ["term.sign-in"]],
  ["variants", []],
  ["variants accept", ["click-select"]],
  ["variants reject", ["bin-trash"]],
  ["discover", ["."]],
  ["index", []],
  ["stats", []],
  ["clean", []],
  ["init", []],
];

/** Commands that ask questions as they go, so they have text output only. */
const TEXT_ONLY = ["variants review"];

/** These two shipped their JSON before the others and keep their field order. */
const OWN_ORDER = ["check", "report"];

const SHARED = [
  "schemaVersion",
  "tulisVersion",
  "command",
  "elapsedMs",
  "warnings",
];

let repo: TestRepo;
let folder: string;

function pair(id: string, words: readonly string[]) {
  return {
    id,
    words,
    templates: { templatePairs: 2, docs: 2, examples: [] },
    history: null,
  };
}

beforeAll(async () => {
  folder = mkdtempSync(join(tmpdir(), "tulis-json-commands-"));
  repo = await createTestRepo();
  const files: Record<string, string> = {
    ".tulis/variants.yaml":
      'version: 1\ngroups:\n  - id: sign-in\n    kind: synonym\n    variants: ["log in", "login"]\n',
  };
  for (let i = 1; i <= 3; i++) {
    files[`docs/guides/guide-${String(i)}.md`] =
      "# Set up the agent\n\nYou log in first.\n";
  }
  await repo.commit({ message: "docs", files, date: COMMIT_DATE });
  await repo.git(["config", "user.name", "Ada"]);
  repo.writeFile(PAGE, "# A new page\n\nThen login again.\n");
  savePendingList(
    repo,
    JSON.stringify({
      groups: [
        pair("bin-trash", ["bin", "trash"]),
        pair("click-select", ["click", "select"]),
      ],
      overLimit: 0,
    }),
  );
}, 60_000);

afterAll(() => {
  repo.cleanup();
  rmSync(folder, { recursive: true, force: true });
});

async function tulis(cwd: string, args: readonly string[]) {
  const run = capture(cwd, { env: { ...process.env, GITHUB_ACTIONS: "" } });
  const code = await runCli([...args], run.io);
  return { code, stdout: run.stdout(), stderr: run.stderr() };
}

/** The command names listed by a help page, without the flower line. */
async function listed(args: readonly string[]): Promise<string[]> {
  const { stdout } = await tulis(process.cwd(), [...args, "--help"]);
  return stdout
    .split("\n")
    .filter((line) => /^ {2}[a-z]/.test(line))
    .map((line) => line.trim().split(" ")[0] ?? "");
}

function object(stdout: string): Record<string, unknown> {
  // Parsing fails when there is more than one value on stdout.
  const value: unknown = JSON.parse(stdout);
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new Error("expected one JSON object");
  }
  return Object.fromEntries(Object.entries(value));
}

describe("every command", () => {
  it("is in this test's list", async () => {
    const names: string[] = [];
    for (const name of await listed([])) {
      const subcommands = await listed([name]);
      names.push(name, ...subcommands.map((sub) => `${name} ${sub}`));
    }
    const known = [...RUNS.map(([name]) => name), ...TEXT_ONLY];
    expect(names.sort()).toEqual(known.sort());
  });

  it.each([...RUNS.map(([name]) => name), ...TEXT_ONLY])(
    "tulis %s offers --format only when it has JSON output",
    async (name) => {
      const args = [...name.split(" "), "--help"];
      const { stdout } = await tulis(process.cwd(), args);
      expect(stdout.includes("--format <format>")).toBe(
        !TEXT_ONLY.includes(name),
      );
    },
  );

  it.each(RUNS)("tulis %s prints one JSON object", T, async (name, args) => {
    const all = [...name.split(" "), ...args, "--format", "json"];
    const { code, stdout } = await tulis(repo.dir, all);
    expect(code).toBe(0);
    const value = object(stdout);
    expect(value).toMatchObject({
      schemaVersion: 1,
      tulisVersion: readCliVersion(),
      command: name,
    });
    expect(Number.isInteger(value["elapsedMs"])).toBe(true);
    const warnings = value["warnings"];
    expect(Array.isArray(warnings)).toBe(true);
    for (const line of Array.isArray(warnings) ? warnings : []) {
      expect(typeof line).toBe("string");
    }
    expect(value).not.toHaveProperty("error");
    if (!OWN_ORDER.includes(name)) {
      expect(Object.keys(value).slice(0, SHARED.length)).toEqual(SHARED);
    }
  });

  it.each(RUNS)("tulis %s says why it failed", T, async (name, args) => {
    // A folder outside any git repo; discover is told to read it.
    const rest = name === "discover" ? [folder] : args;
    const all = [...name.split(" "), ...rest, "--format", "json"];
    const { code, stdout, stderr } = await tulis(folder, all);
    expect(code).toBe(2);
    const value = object(stdout);
    expect(value).toEqual({
      schemaVersion: 1,
      tulisVersion: readCliVersion(),
      command: name,
      warnings: [],
      error: { code: "not-a-git-repo", message: stderr.slice(0, -1) },
    });
    expect(stderr).toContain("Not a git repo.");
  });
});
