import { createTestRepo, type TestRepo } from "@tulis/testkit";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { findGit, type GitExecutable } from "../git/find-git.js";
import {
  createGitRunner,
  type GitProcess,
  type GitRunner,
} from "../git/git-runner.js";
import type { DocFile } from "../indexer/list-docs.js";
import { MAX_FRONTMATTER_BYTES } from "../markdown/frontmatter-data.js";
import { detectDocTypes } from "./detect-doc-types.js";
import { detectSetup } from "./detect-setup.js";
import type { DetectedSetup } from "./setup-model.js";

const TIMEOUT = { timeout: 30_000 };
let git: GitExecutable;
const repos: TestRepo[] = [];

beforeAll(async () => {
  git = await findGit();
});

afterEach(() => {
  for (const repo of repos.splice(0)) repo.cleanup();
});

async function detect(
  files: Record<string, string>,
): Promise<{ repo: TestRepo; setup: DetectedSetup }> {
  const repo = await createTestRepo();
  repos.push(repo);
  await repo.commit({ message: "one", files });
  const setup = await detectSetup(createGitRunner(git, repo.dir));
  return { repo, setup };
}

function typed(type: string, end = "\n"): string {
  return ["---", `content_type: ${type}`, "---", "Text.", ""].join(end);
}

describe("detectSetup", () => {
  it("reads the prod commit, not the working tree", TIMEOUT, async () => {
    const { repo } = await detect({
      "docs/a.md": typed("task"),
      "docs/b.mdx": typed("concept", "\r\n"),
      // The same blob twice counts for each page.
      "docs/c.md": typed("task"),
      "docs/d.md": `${String.fromCodePoint(0xfeff)}${typed('" concept "')}`,
      "docs/e.md": typed("task"),
      "docs-old/post.md": typed("news"),
    });
    repo.writeFile("docs/a.md", typed("changed"));
    repo.writeFile("elsewhere/new.md", "New.");

    const setup = await detectSetup(createGitRunner(git, repo.dir));
    expect(setup).toMatchObject({
      prodRef: { branch: "main" },
      docsFolder: "docs",
      docCount: 5,
      leftOut: 1,
      leftOutMostly: { folder: "docs-old", all: true },
    });
    expect(setup.docTypes).toEqual({
      from: "frontmatter",
      key: "content_type",
      types: [
        { type: "task", docs: 3 },
        { type: "concept", docs: 2 },
      ],
    });
  });

  it("takes types from folders when no key counts", TIMEOUT, async () => {
    const { setup } = await detect({
      "docs/tasks/a.md": "A.",
      "docs/tasks/b.md": "B.",
      "docs/reference/c.md": "C.",
      "docs/index.md": "Index.",
    });
    expect(setup.docTypes).toEqual({
      from: "folders",
      key: undefined,
      types: [
        { type: "tasks", docs: 2 },
        { type: "reference", docs: 1 },
      ],
    });
  });

  it("finds no types in a flat repo, or an empty one", TIMEOUT, async () => {
    const none = { from: "none", key: undefined, types: [] };
    const { setup } = await detect({ "a.md": "A." });
    expect(setup.docsFolder).toBeUndefined();
    expect(setup.docTypes).toEqual(none);
    const empty = await detect({ "code.txt": "x" });
    expect(empty.setup).toMatchObject({
      docCount: 0,
      leftOut: 0,
      leftOutMostly: undefined,
      docTypes: none,
    });
  });

  it("keeps constructor and __proto__ as plain values", TIMEOUT, async () => {
    const { setup } = await detect({
      "a.md": typed("constructor"),
      "b.md": typed("toString"),
      "c.md": typed("__proto__"),
      "d.md": "---\n__proto__: task\nconstructor: task\n---\n",
    });
    expect(setup.docTypes.types).toEqual([
      { type: "constructor", docs: 1 },
      { type: "toString", docs: 1 },
    ]);
  });

  it("counts huge blocks and huge pages as no value", TIMEOUT, async () => {
    const filler = "k: v\n".repeat(MAX_FRONTMATTER_BYTES / 5);
    const { setup } = await detect({
      "a.md": `---\ncontent_type: task\n${filler}---\n`,
      "b.md": `${typed("concept")}${"x".repeat(1024 * 1024)}`,
      "c.md": typed("task"),
      "d.md": typed("concept"),
      "e.md": "E.",
    });
    // 2 of 5 pages have a value, which is under half.
    expect(setup.docTypes.from).toBe("none");
  });
});

describe("detectDocTypes", () => {
  /** A runner that keeps every process it starts and what each was sent. */
  function watched(
    repo: TestRepo,
    started: GitProcess[],
    sent: string[],
  ): GitRunner {
    const runner = createGitRunner(git, repo.dir);
    return {
      ...runner,
      start(command, args, options) {
        const process = runner.start(command, args, options);
        const write = process.stdin.write.bind(process.stdin);
        process.stdin.write = (chunk: unknown) => {
          sent.push(String(chunk).trim());
          return write(chunk);
        };
        started.push(process);
        return process;
      },
    };
  }

  async function page(repo: TestRepo, path: string): Promise<DocFile> {
    const blobId = (await repo.git(["rev-parse", `HEAD:${path}`])).trim();
    return { path, blobId, syntax: "markdown" };
  }

  it("reads a shared blob once and ends git", TIMEOUT, async () => {
    const { repo } = await detect({
      "a.md": typed("task"),
      "b.md": typed("task"),
      "c.md": typed("concept"),
    });
    const pages = await Promise.all(
      ["a.md", "b.md", "c.md"].map((path) => page(repo, path)),
    );
    const started: GitProcess[] = [];
    const sent: string[] = [];
    const found = await detectDocTypes(
      watched(repo, started, sent),
      pages,
      undefined,
    );
    expect(found.types).toEqual([
      { type: "task", docs: 2 },
      { type: "concept", docs: 1 },
    ]);
    expect(sent).toEqual([pages[0]?.blobId, pages[2]?.blobId]);
    expect(started.map((process) => process.stdin.writableEnded)).toEqual([
      true,
    ]);
  });

  it("ends git when a read fails", TIMEOUT, async () => {
    const { repo } = await detect({ "a/a.md": typed("task") });
    const tree = await page(repo, "a");
    const started: GitProcess[] = [];
    await expect(
      detectDocTypes(watched(repo, started, []), [tree], undefined),
    ).rejects.toThrow("not a blob");
    expect(started.map((process) => process.stdin.writableEnded)).toEqual([
      true,
    ]);
  });
});
