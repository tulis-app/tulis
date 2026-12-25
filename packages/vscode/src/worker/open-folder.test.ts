import { mkdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { GitSetupError, NoProdRefError, TeamFileUseError } from "@tulis/pena";
import { createTestRepo, type TestRepo } from "@tulis/testkit";
import { afterEach, describe, expect, it } from "vitest";
import { failureFor, openFolder } from "./open-folder.js";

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

describe("failureFor", () => {
  it.each([
    [new GitSetupError("not-found", "words"), "no-git"],
    [new NoProdRefError("main", []), "no-prod-branch"],
    [new TeamFileUseError(".tulis/config.yaml", []), "team-file"],
  ])("names %s without its message", (error, problem) => {
    expect(failureFor(error)).toStrictEqual({
      kind: "failed",
      problem,
      errorName: undefined,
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
