import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createTestRepo, type TestRepo } from "@tulis/testkit";
import { afterEach, describe, expect, it } from "vitest";
import { CORPUS_SETTINGS, createCorpusCopy } from "./corpus-copy.ts";
import type { CorpusCopy } from "./corpus-copy.ts";

const CONFIG = "version: 1\n";
const repos: TestRepo[] = [];
const copies: CorpusCopy[] = [];

async function makeSource(): Promise<{ repo: TestRepo; commit: string }> {
  const repo = await createTestRepo();
  repos.push(repo);
  const commit = await repo.commit({
    message: "add doc",
    files: { "docs/a.md": "# A\n" },
  });
  return { repo, commit };
}

async function copyOf(repo: TestRepo): Promise<CorpusCopy> {
  const copy = await createCorpusCopy({
    corpusDir: repo.dir,
    configYaml: CONFIG,
  });
  copies.push(copy);
  return copy;
}

function listFiles(dir: string): string[] {
  return readdirSync(dir, { recursive: true, encoding: "utf8" }).sort();
}

afterEach(async () => {
  for (const copy of copies.splice(0)) {
    await copy.remove();
  }
  for (const repo of repos.splice(0)) {
    repo.cleanup();
  }
});

describe("createCorpusCopy", () => {
  it("points refs/heads/main at the source HEAD and reads source files", async () => {
    const { repo, commit } = await makeSource();
    const copy = await copyOf(repo);
    const run = (args: string[]): Promise<string> =>
      repo.git(["-C", copy.dir, ...args]);
    expect((await run(["rev-parse", "refs/heads/main"])).trim()).toBe(commit);
    expect(await run(["show", `${commit}:docs/a.md`])).toBe("# A\n");
  });

  it("writes the config file", async () => {
    const { repo } = await makeSource();
    const copy = await copyOf(repo);
    expect(existsSync(join(copy.dir, ".tulis", "config.yaml"))).toBe(true);
  });

  it("changes nothing in the source", async () => {
    const { repo } = await makeSource();
    const before = {
      refs: await repo.git(["for-each-ref"]),
      files: listFiles(join(repo.dir, ".git")),
    };
    const copy = await copyOf(repo);
    mkdirSync(join(copy.dir, ".git", "tulis"));
    await copy.resetCache();
    await copy.remove();
    expect(await repo.git(["for-each-ref"])).toBe(before.refs);
    expect(listFiles(join(repo.dir, ".git"))).toEqual(before.files);
  });

  it("throws when the corpus is missing", async () => {
    const missing = join(tmpdir(), "tulis-no-such-corpus");
    await expect(
      createCorpusCopy({ corpusDir: missing, configYaml: CONFIG }),
    ).rejects.toThrow(
      `Corpus not found at ${missing}. Run pnpm corpora first.`,
    );
  });

  it("removes the temp folder when a git step fails", async () => {
    const { repo } = await makeSource();
    const dirs: string[] = [];
    await expect(
      createCorpusCopy({
        corpusDir: repo.dir,
        configYaml: CONFIG,
        runGit: (args, cwd) => {
          if (args[0] === "update-ref") {
            dirs.push(cwd);
            return Promise.reject(new Error("boom"));
          }
          return Promise.resolve(args[0] === "rev-parse" ? "a".repeat(40) : "");
        },
      }),
    ).rejects.toThrow("boom");
    // The runner is fake, so only the folder made by mkdtemp exists: it is gone.
    expect(dirs).toHaveLength(1);
    expect(existsSync(dirs[0] ?? "")).toBe(false);
  });
});

describe("the shallow marker", () => {
  async function shallowSource(): Promise<TestRepo> {
    const { repo } = await makeSource();
    const commit = (await repo.git(["rev-parse", "HEAD"])).trim();
    // Same content as a depth-1 clone's marker: the commit has parents git cannot find.
    writeFileSync(join(repo.dir, ".git", "shallow"), `${commit}\n`);
    return repo;
  }

  it("is copied by default", async () => {
    const repo = await shallowSource();
    const copy = await copyOf(repo);
    const copied = join(copy.dir, ".git", "shallow");
    expect(readFileSync(copied, "utf8")).toBe(
      readFileSync(join(repo.dir, ".git", "shallow"), "utf8"),
    );
  });

  it("is not copied with withHistory", async () => {
    const repo = await shallowSource();
    const copy = await createCorpusCopy({
      corpusDir: repo.dir,
      configYaml: CONFIG,
      withHistory: true,
    });
    copies.push(copy);
    expect(existsSync(join(copy.dir, ".git", "shallow"))).toBe(false);
  });

  it("is not invented when the corpus has none", async () => {
    const { repo } = await makeSource();
    const copy = await copyOf(repo);
    expect(existsSync(join(copy.dir, ".git", "shallow"))).toBe(false);
  });
});

describe("resetCache", () => {
  it("removes .git/tulis and nothing else", async () => {
    const { repo } = await makeSource();
    const copy = await copyOf(repo);
    const cache = join(copy.dir, ".git", "tulis");
    mkdirSync(join(cache, "deep"), { recursive: true });
    writeFileSync(join(cache, "deep", "x"), "x");
    const sibling = join(copy.dir, ".git", "sibling.txt");
    writeFileSync(sibling, "keep");
    await copy.resetCache();
    expect(existsSync(cache)).toBe(false);
    expect(existsSync(sibling)).toBe(true);
    expect(existsSync(join(copy.dir, ".tulis", "config.yaml"))).toBe(true);
    expect((await repo.git(["-C", copy.dir, "rev-parse", "main"])).length).toBe(
      41,
    );
  });

  it("is fine when there is no cache", async () => {
    const { repo } = await makeSource();
    const copy = await copyOf(repo);
    await expect(copy.resetCache()).resolves.toBeUndefined();
  });
});

describe("remove", () => {
  it("deletes the whole folder and can be called twice", async () => {
    const { repo } = await makeSource();
    const copy = await copyOf(repo);
    await copy.remove();
    expect(existsSync(copy.dir)).toBe(false);
    await expect(copy.remove()).resolves.toBeUndefined();
  });
});

describe("CORPUS_SETTINGS", () => {
  it("names the two corpus folders", () => {
    expect(CORPUS_SETTINGS.kubernetes.folder).toBe("kubernetes-website");
    expect(CORPUS_SETTINGS.gitlab.folder).toBe("gitlab");
    expect(CORPUS_SETTINGS.govuk.folder).toBe("govuk-developer-docs");
  });
});
