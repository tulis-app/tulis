import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { TestRepo } from "@tulis/testkit";
import { afterEach, describe, expect, it } from "vitest";
import { createGitRunner } from "../corpora/fetch-corpus.ts";
import { DEMO_PAGE_PATH, prepareDemoRepo } from "./demo-repo.ts";
import { createStandInCorpus } from "./test-support.ts";

const git = createGitRunner();
const repos: TestRepo[] = [];
const roots: string[] = [];

function makeRoot(): string {
  const root = realpathSync.native(
    mkdtempSync(join(tmpdir(), "tulis-demo-test-")),
  );
  roots.push(root);
  return root;
}

async function makeCorpus(): Promise<{ repo: TestRepo; commit: string }> {
  const corpus = await createStandInCorpus();
  repos.push(corpus.repo);
  return corpus;
}

function run(dir: string, args: string[]): Promise<string> {
  return git(args, dir, 30_000);
}

afterEach(() => {
  for (const repo of repos.splice(0)) {
    repo.cleanup();
  }
  for (const root of roots.splice(0)) {
    rmSync(root, { recursive: true, force: true });
  }
});

describe("prepareDemoRepo", () => {
  it("makes the demo repo with one commit over main that adds only the page", async () => {
    const { repo, commit } = await makeCorpus();
    const root = makeRoot();
    const demo = await prepareDemoRepo({
      repoRoot: root,
      corpusDir: repo.dir,
      pageText: "# Demo\n",
    });
    expect(demo.dir).toBe(join(root, ".cache", "demo", "gitlab"));
    expect(demo.page).toBe(DEMO_PAGE_PATH);
    expect((await run(demo.dir, ["rev-parse", "main"])).trim()).toBe(commit);
    expect((await run(demo.dir, ["symbolic-ref", "HEAD"])).trim()).toBe(
      "refs/heads/demo",
    );
    expect(
      (await run(demo.dir, ["rev-list", "--count", "main..demo"])).trim(),
    ).toBe("1");
    expect((await run(demo.dir, ["rev-parse", "demo^"])).trim()).toBe(commit);
    const changed = await run(demo.dir, [
      "diff-tree",
      "--no-commit-id",
      "--name-status",
      "-r",
      "demo",
    ]);
    expect(changed.trim()).toBe(`A\t${DEMO_PAGE_PATH}`);
    const author = await run(demo.dir, [
      "log",
      "-1",
      "--format=%an <%ae>",
      "demo",
    ]);
    expect(author.trim()).toBe("Tulis Demo <demo@tulis.invalid>");
  }, 30_000);

  it("holds only the page and the config in the work tree", async () => {
    const { repo } = await makeCorpus();
    const root = makeRoot();
    const demo = await prepareDemoRepo({
      repoRoot: root,
      corpusDir: repo.dir,
      pageText: "# Demo\n",
    });
    const files = readdirSync(demo.dir, {
      recursive: true,
      withFileTypes: true,
    })
      .filter((entry) => entry.isFile())
      .map((entry) => join(entry.parentPath, entry.name))
      .filter((path) => !path.includes(join(demo.dir, ".git")))
      .map((path) => path.slice(demo.dir.length + 1).replaceAll("\\", "/"))
      .sort();
    expect(files).toEqual([".tulis/config.yaml", DEMO_PAGE_PATH]);
    expect(
      readFileSync(join(demo.dir, ".tulis", "config.yaml"), "utf8"),
    ).toContain('"doc/**/*.md"');
  });

  it("borrows the corpus objects instead of copying them", async () => {
    const { repo } = await makeCorpus();
    const demo = await prepareDemoRepo({
      repoRoot: makeRoot(),
      corpusDir: repo.dir,
      pageText: "# Demo\n",
    });
    const alternates = readFileSync(
      join(demo.dir, ".git", "objects", "info", "alternates"),
      "utf8",
    );
    expect(alternates.trim()).toBe(join(repo.dir, ".git", "objects"));
  });

  it("reuses the folder on a rerun, keeps the index cache and keeps one commit", async () => {
    const { repo } = await makeCorpus();
    const root = makeRoot();
    const options = {
      repoRoot: root,
      corpusDir: repo.dir,
      pageText: "# Demo\n",
    };
    const first = await prepareDemoRepo(options);
    const marker = join(first.dir, ".git", "tulis", "marker.txt");
    mkdirSync(join(first.dir, ".git", "tulis"), { recursive: true });
    writeFileSync(marker, "kept");
    const second = await prepareDemoRepo({ ...options, pageText: "# Two\n" });
    expect(second.dir).toBe(first.dir);
    expect(existsSync(marker)).toBe(true);
    expect(
      (await run(second.dir, ["rev-list", "--count", "main..demo"])).trim(),
    ).toBe("1");
    expect(
      readFileSync(join(second.dir, ...DEMO_PAGE_PATH.split("/")), "utf8"),
    ).toBe("# Two\n");
    expect(await run(second.dir, ["show", `demo:${DEMO_PAGE_PATH}`])).toBe(
      "# Two\n",
    );
  }, 30_000);

  it("rebuilds a folder that points at another corpus", async () => {
    const first = await makeCorpus();
    const second = await makeCorpus();
    const root = makeRoot();
    const demo = await prepareDemoRepo({
      repoRoot: root,
      corpusDir: first.repo.dir,
      pageText: "# Demo\n",
    });
    const marker = join(demo.dir, ".git", "tulis", "marker.txt");
    mkdirSync(join(demo.dir, ".git", "tulis"), { recursive: true });
    writeFileSync(marker, "old");
    await prepareDemoRepo({
      repoRoot: root,
      corpusDir: second.repo.dir,
      pageText: "# Demo\n",
    });
    expect(existsSync(marker)).toBe(false);
    const alternates = readFileSync(
      join(demo.dir, ".git", "objects", "info", "alternates"),
      "utf8",
    );
    expect(alternates.trim()).toBe(join(second.repo.dir, ".git", "objects"));
  }, 30_000);

  it("rebuilds a folder whose main is stale", async () => {
    const { repo } = await makeCorpus();
    const root = makeRoot();
    const options = {
      repoRoot: root,
      corpusDir: repo.dir,
      pageText: "# Demo\n",
    };
    const demo = await prepareDemoRepo(options);
    const marker = join(demo.dir, ".git", "tulis", "marker.txt");
    mkdirSync(join(demo.dir, ".git", "tulis"), { recursive: true });
    writeFileSync(marker, "old");
    const newer = await repo.commit({
      message: "more",
      files: { "doc/new.md": "# New\n" },
    });
    await prepareDemoRepo(options);
    expect(existsSync(marker)).toBe(false);
    expect((await run(demo.dir, ["rev-parse", "main"])).trim()).toBe(newer);
    expect((await run(demo.dir, ["rev-parse", "demo^"])).trim()).toBe(newer);
  }, 30_000);

  it("rebuilds a folder that is not a git repository", async () => {
    const { repo } = await makeCorpus();
    const root = makeRoot();
    const dir = join(root, ".cache", "demo", "gitlab");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "stray.txt"), "x");
    await prepareDemoRepo({
      repoRoot: root,
      corpusDir: repo.dir,
      pageText: "# Demo\n",
    });
    expect(existsSync(join(dir, "stray.txt"))).toBe(false);
    expect(existsSync(join(dir, ".git"))).toBe(true);
  }, 30_000);

  it("rebuilds a folder whose .git is a link, and leaves the link target alone", async () => {
    const { repo } = await makeCorpus();
    const root = makeRoot();
    const options = {
      repoRoot: root,
      corpusDir: repo.dir,
      pageText: "# Demo\n",
    };
    const first = await prepareDemoRepo(options);
    // A link to a copy that would pass the alternates and main checks.
    const outside = makeRoot();
    const moved = join(outside, "moved-git");
    renameSync(join(first.dir, ".git"), moved);
    symlinkSync(moved, join(first.dir, ".git"), "junction");
    await prepareDemoRepo(options);
    expect(lstatSync(join(first.dir, ".git")).isDirectory()).toBe(true);
    expect(existsSync(join(moved, "objects", "info", "alternates"))).toBe(true);
  }, 30_000);

  it("copies .git/shallow from a shallow corpus", async () => {
    const { repo } = await makeCorpus();
    const demo = await prepareDemoRepo({
      repoRoot: makeRoot(),
      corpusDir: repo.dir,
      pageText: "# Demo\n",
    });
    // The stand-in corpus is not shallow, so no shallow file is copied.
    expect(existsSync(join(demo.dir, ".git", "shallow"))).toBe(false);
    writeFileSync(join(repo.dir, ".git", "shallow"), "");
    const again = await prepareDemoRepo({
      repoRoot: makeRoot(),
      corpusDir: repo.dir,
      pageText: "# Demo\n",
    });
    expect(existsSync(join(again.dir, ".git", "shallow"))).toBe(true);
  }, 30_000);

  it("says to run pnpm corpora when the corpus is missing", async () => {
    const root = makeRoot();
    const corpusDir = join(root, "no-corpus");
    mkdirSync(corpusDir);
    await expect(
      prepareDemoRepo({ repoRoot: root, corpusDir, pageText: "# Demo\n" }),
    ).rejects.toThrow(
      `GitLab corpus not found at ${corpusDir}. Run pnpm corpora first.`,
    );
    expect(existsSync(join(root, ".cache"))).toBe(false);
  });
});
