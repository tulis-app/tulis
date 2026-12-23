import {
  chmodSync,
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
import { stripVTControlCharacters } from "node:util";
import { createTestRepo, type TestRepo } from "@tulis/testkit";
import { afterEach, describe, expect, it, vi } from "vitest";
import { runCli } from "./run-cli.js";
import { capture } from "./test-support.js";

const hooks = vi.hoisted(() => ({ alreadyThere: false }));

// Lets a test stand in for a file that appears while init is running.
vi.mock("@tulis/pena", async (importOriginal) => {
  const original = await importOriginal<typeof import("@tulis/pena")>();
  return {
    ...original,
    writeSetup: (...args: Parameters<typeof original.writeSetup>) =>
      hooks.alreadyThere
        ? Promise.resolve({ status: "already-present" })
        : original.writeSetup(...args),
  };
});

const T = { timeout: 30_000 };
/** Windows has no such permission bits, and root ignores them. */
const cannotDenyAccess =
  process.platform === "win32" || process.getuid?.() === 0;
const ESC = String.fromCodePoint(0x1b);
const BIDI = String.fromCodePoint(0x202e);
const CSI = String.fromCodePoint(0x9b);
const ALREADY = "Already set up: .tulis/config.yaml exists. Nothing changed.\n";
const repos: TestRepo[] = [];
const folders: string[] = [];

afterEach(() => {
  hooks.alreadyThere = false;
  for (const repo of repos.splice(0)) repo.cleanup();
  for (const folder of folders.splice(0)) {
    rmSync(folder, { recursive: true, force: true });
  }
});

async function newRepo(
  files: Readonly<Record<string, string>>,
  branch = "main",
): Promise<TestRepo> {
  const repo = await createTestRepo({ branch });
  repos.push(repo);
  await repo.commit({ message: "docs", files });
  return repo;
}

async function tulis(
  cwd: string,
  args: readonly string[],
  env: NodeJS.ProcessEnv = { ...process.env, GITHUB_ACTIONS: "" },
) {
  const run = capture(cwd, { env });
  const code = await runCli([...args], run.io);
  return { code, stdout: run.stdout(), stderr: run.stderr() };
}

function configPath(repo: TestRepo): string {
  return join(repo.dir, ".tulis", "config.yaml");
}

function page(type: string): string {
  return `---\ncontent_type: ${type}\n---\n\n# A page\n\nRun the tool.\n`;
}

const FRONTMATTER_REPO = {
  "docs/a.md": page("task"),
  "docs/b.md": page("task"),
  "docs/c.md": page("concept"),
  "blog/post.md": "# Post\n\nNews.\n",
};

describe("tulis init", () => {
  it(
    "saves what it finds, and later commands use it",
    { timeout: 60_000 },
    async () => {
      const repo = await newRepo(FRONTMATTER_REPO);
      expect(await tulis(repo.dir, ["init"])).toEqual({
        code: 0,
        stdout: [
          "Saved .tulis/config.yaml",
          "",
          "  Prod branch   main",
          "  Docs folder   docs (3 pages)",
          "  Left out      1 page, in blog",
          "  Doc types     from content_type: task, concept",
          "",
          "Wrong? Edit .tulis/config.yaml. Next: tulis report",
          "",
        ].join("\n"),
        stderr: "",
      });
      expect((await tulis(repo.dir, ["report"])).code).toBe(0);
      const check = await tulis(repo.dir, ["check", "blog/post.md"]);
      expect(check.stdout).toBe(
        "blog/post.md\nNot checked: outside your docs set (include and exclude in .tulis/config.yaml).\n",
      );
      expect(check.code).toBe(0);
    },
  );

  it("works from a subfolder of a master repo", T, async () => {
    const repo = await newRepo(
      { "tasks/a.md": "A.", "tasks/b.md": "B.", "reference/c.md": "C." },
      "master",
    );
    expect(await tulis(join(repo.dir, "tasks"), ["init"])).toEqual({
      code: 0,
      stdout: [
        "Saved .tulis/config.yaml",
        "",
        "  Prod branch   master",
        "  Docs folder   whole repo (3 pages)",
        "  Doc types     from folders: tasks, reference",
        "",
        "Wrong? Edit .tulis/config.yaml. Next: tulis report",
        "",
      ].join("\n"),
      stderr: "",
    });
    expect(readFileSync(configPath(repo), "utf8")).toContain(
      "prodBranch: master\n",
    );
  });

  it("leaves an existing file alone, even a broken one", T, async () => {
    // No prod branch can be told here, so detection would fail if it ran.
    const repo = await newRepo({ "a.md": "A." }, "dev");
    await repo.createBranch("next");
    mkdirSync(join(repo.dir, ".tulis"));
    writeFileSync(configPath(repo), "a: [\n");
    expect(await tulis(repo.dir, ["init"])).toEqual({
      code: 0,
      stdout: ALREADY,
      stderr: "",
    });
    expect(readFileSync(configPath(repo), "utf8")).toBe("a: [\n");
  });

  it("says the same when the file appears while it runs", T, async () => {
    const repo = await newRepo({ "a.md": "A." });
    hooks.alreadyThere = true;
    expect((await tulis(repo.dir, ["init"])).stdout).toBe(ALREADY);
  });

  it("saves nothing when the prod branch is unclear", T, async () => {
    const repo = await newRepo({ "a.md": "A." }, "dev");
    await repo.createBranch("next");
    expect(await tulis(repo.dir, ["init"])).toEqual({
      code: 2,
      stdout: "",
      stderr:
        "Can't tell which branch is prod. Set prodBranch in .tulis/config.yaml.\n",
    });
    expect(existsSync(join(repo.dir, ".tulis"))).toBe(false);
  });

  it("says why it can't write the file", T, async () => {
    const repo = await newRepo({ "a.md": "A." });
    writeFileSync(join(repo.dir, ".tulis"), "in the way");
    expect(await tulis(repo.dir, ["init"])).toEqual({
      code: 2,
      stdout: "",
      stderr:
        "Not saved: can't write .tulis/config.yaml (A folder in the way is not a real folder, so nothing was written).\n",
    });
  });

  it("says why when .tulis is a link to itself", T, async () => {
    const repo = await newRepo({ "a.md": "A." });
    const folder = join(repo.dir, ".tulis");
    symlinkSync(folder, folder, "junction");
    expect(await tulis(repo.dir, ["init"])).toEqual({
      code: 2,
      stdout: "",
      stderr:
        "Not saved: can't write .tulis/config.yaml (A folder in the way is not a real folder, so nothing was written).\n",
    });
  });

  it.skipIf(cannotDenyAccess)(
    "says why when .tulis can't be opened",
    T,
    async () => {
      const repo = await newRepo({ "a.md": "A." });
      const folder = join(repo.dir, ".tulis");
      mkdirSync(folder);
      chmodSync(folder, 0o000);
      try {
        expect(await tulis(repo.dir, ["init"])).toEqual({
          code: 2,
          stdout: "",
          stderr:
            "Not saved: can't write .tulis/config.yaml (The file could not be written).\n",
        });
      } finally {
        chmodSync(folder, 0o755);
      }
    },
  );

  it("saves in the worktree it runs in", T, async () => {
    const repo = await newRepo(FRONTMATTER_REPO);
    const parent = mkdtempSync(join(tmpdir(), "tulis-init-"));
    folders.push(parent);
    const worktree = join(parent, "wt");
    await repo.git(["worktree", "add", "-q", "-b", "other", worktree]);
    const { code } = await tulis(join(worktree, "docs"), ["init"]);
    expect(code).toBe(0);
    expect(existsSync(join(worktree, ".tulis", "config.yaml"))).toBe(true);
    expect(existsSync(join(repo.dir, ".tulis"))).toBe(false);
  });

  it("cleans hostile folder and branch names", T, async () => {
    const branch = `ma${BIDI}in`;
    const repo = await newRepo(
      {
        [`docs/to${CSI}do/a.md`]: "A.",
        "docs/b.md": "B.",
        [`##[error]${BIDI}x/c.md`]: "C.",
      },
      branch,
    );
    const { code, stdout, stderr } = await tulis(repo.dir, ["init"], {
      ...process.env,
      GITHUB_ACTIONS: "true",
    });
    expect({ code, stderr }).toEqual({ code: 0, stderr: "" });
    expect(stdout).toContain("  Prod branch   ma?in\n");
    expect(stdout).toContain("1 page, in ## [error]?x\n");
    expect(stdout).toContain("from folders: to?do\n");
    expect(stdout).not.toContain("##[");
    for (const char of [ESC, BIDI, CSI]) {
      expect(stdout).not.toContain(char);
    }
  });

  it.each([
    ["colour", true],
    ["plain text", false],
  ])("prints %s", T, async (_name, terminal) => {
    const repo = await newRepo({ "a.md": "A." });
    const run = capture(repo.dir, {
      env: {
        ...process.env,
        NO_COLOR: undefined,
        CI: undefined,
        TERM: undefined,
        GITHUB_ACTIONS: undefined,
      },
    });
    let stdout = "";
    const io = {
      ...run.io,
      stdout: {
        isTTY: terminal,
        write(text: string) {
          stdout += text;
        },
      },
    };
    vi.stubEnv("NO_COLOR", undefined);
    expect(await runCli(["init"], io)).toBe(0);
    vi.unstubAllEnvs();
    expect(stdout.includes(`${ESC}[1mSaved .tulis/config.yaml`)).toBe(terminal);
    expect(stdout.includes(`${ESC}[2mProd branch`)).toBe(terminal);
    expect(stdout.includes(`${ESC}[36mtulis report`)).toBe(terminal);
    expect(stripVTControlCharacters(stdout)).toContain(
      "  Prod branch   main\n",
    );
  });

  it("needs a git repo", T, async () => {
    const folder = mkdtempSync(join(tmpdir(), "tulis-init-"));
    folders.push(folder);
    const { code, stderr } = await tulis(folder, ["init"]);
    expect(code).toBe(2);
    expect(stderr).toContain("Not a git repo.");
    expect(existsSync(join(folder, ".tulis"))).toBe(false);
  });
});
