import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createTestRepo, type TestRepo } from "@tulis/testkit";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createBranchChooser } from "./branch-chooser.js";
import { createFolderTurns, SAVES_KEY } from "./folder-turns.js";

const repos: TestRepo[] = [];

afterEach(() => {
  for (const repo of repos.splice(0)) repo.cleanup();
});

const SLOW = { timeout: 30_000 };

async function newRepo(config?: string): Promise<TestRepo> {
  const repo = await createTestRepo({ branch: "master" });
  repos.push(repo);
  await repo.commit({ message: "docs", files: { "a.md": "# A\n" } });
  if (config !== undefined) repo.writeFile(".tulis/config.yaml", config);
  return repo;
}

function chooser() {
  const saves = createFolderTurns({ settled: () => Promise.resolve() });
  return { saves, ...createBranchChooser({ gitPath: undefined }, saves) };
}

const configOf = (repo: TestRepo) =>
  readFileSync(join(repo.dir, ".tulis", "config.yaml"), "utf8");

describe("the branch chooser", SLOW, () => {
  it("lists branches while the config names a missing one", async () => {
    const repo = await newRepo("version: 1\nprodBranch: gone\n");
    expect(await chooser().list(repo.dir)).toEqual({
      kind: "branches",
      names: ["master"],
    });
  });

  it("saves a branch that exists", async () => {
    const repo = await newRepo();
    const choice = { folder: repo.dir, branch: "master" };
    expect(await chooser().choose(choice)).toEqual({ kind: "saved" });
    expect(configOf(repo)).toContain("prodBranch: master\n");
  });

  it("saves nothing for a branch that does not exist", async () => {
    const repo = await newRepo("version: 1\n");
    const choice = { folder: repo.dir, branch: "nope" };
    expect(await chooser().choose(choice)).toMatchObject({
      kind: "failed",
      problem: "no-prod-branch",
    });
    expect(configOf(repo)).toBe("version: 1\n");
  });

  it("is refused by a config with errors", async () => {
    const repo = await newRepo("version: 1\nminDocs: many\n");
    const choice = { folder: repo.dir, branch: "master" };
    expect(await chooser().choose(choice)).toEqual({ kind: "refused" });
  });

  it("waits for the save before it", async () => {
    const repo = await newRepo();
    const { saves, ...branches } = chooser();
    let release = (): void => undefined;
    const earlier = saves.run(
      SAVES_KEY,
      () =>
        new Promise<void>((done) => {
          release = done;
        }),
    );
    const done = vi.fn();
    const saved = branches
      .choose({ folder: repo.dir, branch: "master" })
      .then(done);
    await new Promise((wake) => setTimeout(wake, 300));
    expect(done).not.toHaveBeenCalled();
    release();
    await Promise.all([earlier, saved]);
    expect(done).toHaveBeenCalledWith({ kind: "saved" });
  });

  it("saves twice at once without harm", async () => {
    const repo = await newRepo();
    const branches = chooser();
    const choice = { folder: repo.dir, branch: "master" };
    const outcomes = await Promise.all([
      branches.choose(choice),
      branches.choose(choice),
    ]);
    expect(outcomes).toEqual([{ kind: "saved" }, { kind: "saved" }]);
    expect(configOf(repo).match(/prodBranch/g)).toHaveLength(1);
  });

  it("says why a folder gives no list", async () => {
    const repo = await newRepo();
    expect(await chooser().list(join(repo.dir, "gone"))).toMatchObject({
      problem: "folder-gone",
    });
  });
});
