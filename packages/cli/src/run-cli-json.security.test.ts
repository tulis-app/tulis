import { mkdirSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createTestRepo, type TestRepo } from "@tulis/testkit";
import { afterEach, describe, expect, it } from "vitest";
import { runCli } from "./run-cli.js";
import { capture, repoForCheck } from "./test-support.js";

const T = { timeout: 30_000 };
const isWindows = process.platform === "win32";
const ESC = String.fromCodePoint(0x1b);
const BIDI = String.fromCodePoint(0x202e);
const repos: TestRepo[] = [];

afterEach(() => {
  for (const repo of repos.splice(0)) repo.cleanup();
});

async function newRepo(
  files: Readonly<Record<string, string>>,
): Promise<TestRepo> {
  const repo = await createTestRepo();
  repos.push(repo);
  await repo.commit({ message: "docs", files });
  return repo;
}

async function tulis(cwd: string, args: readonly string[], actions = "") {
  const env = { ...process.env, GITHUB_ACTIONS: actions };
  const run = capture(cwd, { env });
  const code = await runCli([...args], run.io);
  return { code, stdout: run.stdout(), stderr: run.stderr() };
}

/** The parsed object, without the time taken. */
function parsed(stdout: string): unknown {
  const value: unknown = JSON.parse(stdout);
  if (typeof value !== "object" || value === null) return value;
  return { ...value, elapsedMs: undefined };
}

/** The folder of most left-out pages, from what `tulis init` printed. */
function leftOutFolder(stdout: string): unknown {
  let folder: unknown;
  JSON.parse(stdout, (key, value: unknown) => {
    if (key === "folder") folder = value;
    return value;
  });
  return folder;
}

/** Three pages under docs/ and one under `folder`, so init names that folder. */
function filesWith(folder: string): Record<string, string> {
  return {
    "docs/a.md": "A.",
    "docs/b.md": "B.",
    "docs/c.md": "C.",
    [`${folder}/d.md`]: "D.",
  };
}

describe("hostile names in JSON output", () => {
  it.each(["__proto__", "constructor"])(
    "keeps a folder named %s",
    T,
    async (folder) => {
      const repo = await newRepo(filesWith(folder));
      const { code, stdout } = await tulis(repo.dir, [
        "init",
        "--format",
        "json",
      ]);
      expect(code).toBe(0);
      expect(leftOutFolder(stdout)).toBe(folder);
    },
  );

  // Windows can't hold such a name.
  it.skipIf(isWindows)("keeps control characters as data", T, async () => {
    const folder = `x${ESC}[31m\ny${BIDI}##[error]z`;
    const repo = await newRepo(filesWith(folder));
    const { code, stdout, stderr } = await tulis(
      repo.dir,
      ["init", "--format", "json"],
      "true",
    );
    expect({ code, stderr }).toEqual({ code: 0, stderr: "" });
    expect(leftOutFolder(stdout)).toBe(folder);
    expect(stdout).not.toContain(ESC);
    expect(stdout).not.toContain("##[");
  });

  it("holds no log command, and parses to the same value", T, async () => {
    const files = filesWith("##[error]x");
    const results: unknown[] = [];
    const repo = await newRepo(files);
    const config = join(repo.dir, ".tulis", "config.yaml");
    for (const actions of ["true", ""]) {
      rmSync(config, { force: true });
      const { stdout } = await tulis(
        repo.dir,
        ["init", "--format", "json"],
        actions,
      );
      expect(stdout.includes("##[")).toBe(actions === "");
      results.push(parsed(stdout));
    }
    expect(results[0]).toEqual(results[1]);
  });

  it.each<[readonly string[]]>([
    [["dismiss", `##[error]${BIDI}${ESC}\n::warning::x`]],
    [["stats", "--##[error]"]],
    [["##[error]"]],
  ])("cleans the message of a failed run for %j", T, async (args) => {
    const repo = await newRepo({ "a.md": "A." });
    const all = [...args, "--format", "json"];
    const inActions = await tulis(repo.dir, all, "true");
    expect(inActions.code).toBe(2);
    expect(inActions.stdout).not.toContain("##[");
    expect(inActions.stderr).not.toContain("##[");
    expect(inActions.stderr).not.toMatch(/^::/m);
    const outside = await tulis(repo.dir, all);
    expect(parsed(inActions.stdout)).toEqual(parsed(outside.stdout));
    for (const char of [ESC, BIDI]) {
      expect(outside.stdout).not.toContain(char);
    }
  });

  it("keeps a hostile git user name out of the file name", T, async () => {
    const repo = await repoForCheck();
    repos.push(repo);
    await repo.git(["config", "user.name", `../../x${ESC}${BIDI}`]);
    const { stdout } = await tulis(repo.dir, [
      "dismiss",
      "term.sign-in",
      "--format",
      "json",
    ]);
    const [file = ""] = readdirSync(join(repo.dir, ".tulis", "decisions"));
    expect(file).toMatch(/^[a-z0-9-]+\.yaml$/);
    expect(parsed(stdout)).toMatchObject({
      file: `.tulis/decisions/${file}`,
    });
  });
});

describe("team words and tulis stats --format json", () => {
  const WORDS = ["axolotl", "kiwicloud", "pumacloud", "ibexword", "yakword"];
  const VARIANTS = `version: 1
groups:
  - id: axolotl-cloud
    kind: synonym
    variants: ["kiwicloud", "pumacloud"]
  - id: ibexword-gone
    enabled: false
  - id: yakword-gone
    preferred: "yakword"
`;

  it(
    "gives only how many warnings there are",
    { timeout: 60_000 },
    async () => {
      const repo = await repoForCheck({ ".tulis/variants.yaml": VARIANTS });
      repos.push(repo);
      await repo.git(["config", "user.name", "Ada"]);
      repo.writeFile("docs/guides/new.md", "# A\n\nOpen pumacloud.\n");
      await tulis(repo.dir, ["check", "docs/guides/new.md"]);
      await tulis(repo.dir, ["dismiss", "term.axolotl-cloud"]);
      mkdirSync(join(repo.dir, ".tulis"), { recursive: true });
      writeFileSync(
        join(repo.dir, ".tulis", "config.yaml"),
        "version: 1\naxolotl-setting: true\n",
      );

      // Control: the text run does quote the team's words.
      const text = await tulis(repo.dir, ["stats"]);
      const notes = text.stderr.trimEnd().split("\n");
      for (const word of ["ibexword", "yakword", "axolotl"]) {
        expect(text.stderr).toContain(word);
      }

      const json = await tulis(repo.dir, ["stats", "--format", "json"]);
      expect(json).toMatchObject({ code: 0, stderr: "" });
      expect(parsed(json.stdout)).toMatchObject({
        status: "found",
        warnings: [],
        teamFileWarnings: notes.length,
        teamGroups: { dismissed: 1 },
      });
      for (const word of WORDS) {
        expect(json.stdout.toLowerCase()).not.toContain(word);
      }

      rmSync(join(repo.dir, ".git", "tulis", "stats.json"));
      const none = await tulis(repo.dir, ["stats", "--format", "json"]);
      expect(parsed(none.stdout)).toMatchObject({
        status: "none",
        warnings: [],
        teamFileWarnings: notes.length,
      });
      for (const word of WORDS) {
        expect(none.stdout.toLowerCase()).not.toContain(word);
      }
    },
  );
});
