import { mkdirSync, rmSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import {
  GitSetupError,
  NoProdRefError,
  TeamFileUseError,
  createGitRunner,
  findGit,
} from "@tulis/pena";
import { createTestRepo, type TestRepo } from "@tulis/testkit";
import { afterEach, describe, expect, it } from "vitest";
import { failureFor, failureIn, openFolder } from "./open-folder.js";

const repos: TestRepo[] = [];

afterEach(() => {
  for (const repo of repos.splice(0)) repo.cleanup();
});

async function repoWithDocs(): Promise<TestRepo> {
  const repo = await createTestRepo();
  repos.push(repo);
  await repo.commit({ message: "docs", files: { "docs/a.md": "# A\n" } });
  return repo;
}

const setup = { gitPath: undefined };

describe("openFolder", () => {
  it("opens the repo that holds a subfolder", async () => {
    const repo = await repoWithDocs();
    const opened = await openFolder(setup, join(repo.dir, "docs"));
    expect(opened?.repo.root).toBe(resolve(repo.dir));
    expect(opened?.repo.runner.repoDir).toBe(resolve(repo.dir));
    expect(opened?.seeds.length).toBeGreaterThan(0);
  });

  it("gives the team's own word groups file", async () => {
    const repo = await repoWithDocs();
    repo.writeFile(
      ".tulis/variants.yaml",
      "version: 1\nrejected:\n  - variants: [tap, press]\n",
    );
    const opened = await openFolder(setup, repo.dir);
    expect(opened?.team.rejected).toStrictEqual([
      { variants: ["tap", "press"] },
    ]);
  });

  it("is undefined for a folder in no repo", async () => {
    const repo = await repoWithDocs();
    const plain = join(dirname(repo.dir), "plain");
    mkdirSync(plain);
    expect(await openFolder(setup, plain)).toBeUndefined();
  });

  it("rejects a broken team file", async () => {
    const repo = await repoWithDocs();
    repo.writeFile(".tulis/config.yaml", "version: [\n");
    await expect(openFolder(setup, repo.dir)).rejects.toThrow(TeamFileUseError);
  });
});

describe("failureIn", () => {
  it("says the folder is gone, whatever git said", async () => {
    const repo = await repoWithDocs();
    const runner = createGitRunner(await findGit(), repo.dir);
    const gone = join(repo.dir, "docs");
    rmSync(gone, { recursive: true });
    const error: unknown = await createGitRunner(runner.git, gone)
      .run("rev-parse", ["--git-common-dir"])
      .catch((thrown: unknown) => thrown);
    expect(error).toBeInstanceOf(Error);
    expect(await failureIn(setup, gone, error)).toMatchObject({
      problem: "folder-gone",
    });
  });

  it("says the main branch is missing when branches can't be listed", async () => {
    const repo = await repoWithDocs();
    const outcome = await failureIn(
      { gitPath: join(repo.dir, "no-such-git") },
      repo.dir,
      new NoProdRefError("main", []),
    );
    expect(outcome).toMatchObject({
      problem: "no-prod-branch",
      branch: "main",
    });
  });
});

describe("failureFor", () => {
  it.each([
    [new GitSetupError("not-found", "words"), "no-git"],
    [new NoProdRefError("a b", []), "no-prod-branch"],
    [new TeamFileUseError(".tulis/other.yaml", []), "team-file"],
  ])("names %s without its message", (error, problem) => {
    expect(failureFor(error)).toStrictEqual({
      kind: "failed",
      problem,
      errorName: undefined,
    });
  });

  it("adds the branch, and the file and line of a team file", () => {
    expect(failureFor(new NoProdRefError("main", []))).toMatchObject({
      branch: "main",
    });
    const issue = { key: "", line: 3, message: "words" };
    expect(
      failureFor(new TeamFileUseError(".tulis/config.yaml", [issue])),
    ).toStrictEqual({
      kind: "failed",
      problem: "team-file",
      errorName: undefined,
      file: ".tulis/config.yaml",
      line: 3,
    });
  });

  it("gives only the class name of any other error", () => {
    expect(failureFor(new RangeError("words"))).toStrictEqual({
      kind: "failed",
      problem: "other",
      errorName: "RangeError",
    });
  });
});
