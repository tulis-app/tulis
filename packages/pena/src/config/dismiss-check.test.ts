import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createTestRepo, type TestRepo } from "@tulis/testkit";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { findGit, type GitExecutable } from "../git/find-git.js";
import { createGitRunner } from "../git/git-runner.js";
import type { GitRunner } from "../git/git-runner.js";
import { dismissCheck } from "./dismiss-check.js";
import { loadDecisions } from "./load-decisions.js";
import { isDecisionsFileName } from "./writer-file.js";

const TIMEOUT = 30_000;
const CHECK = "term.sign-in";
let git: GitExecutable;
const repos: TestRepo[] = [];
const folders: string[] = [];

beforeAll(async () => {
  git = await findGit();
});

afterEach(() => {
  for (const repo of repos.splice(0)) repo.cleanup();
  for (const folder of folders.splice(0)) {
    rmSync(folder, { recursive: true, force: true });
  }
});

interface Setup {
  readonly repo: TestRepo;
  readonly runner: GitRunner;
}

/** A repo whose git user name is `name` (none when undefined), with an empty HOME. */
async function setup(name: string | undefined): Promise<Setup> {
  const repo = await createTestRepo();
  repos.push(repo);
  const home = mkdtempSync(join(tmpdir(), "tulis-home-"));
  folders.push(home);
  if (name !== undefined) {
    await repo.git(["config", "user.name", name]);
  }
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    HOME: home,
    USERPROFILE: home,
    XDG_CONFIG_HOME: home,
  };
  return { repo, runner: createGitRunner(git, repo.dir, env) };
}

function decisionsFolder(repo: TestRepo): string {
  return join(repo.dir, ".tulis", "decisions");
}

describe("dismissCheck", () => {
  it(
    "saves under the writer's name and counts up on a second call",
    { timeout: TIMEOUT },
    async () => {
      const name = `Jos${String.fromCodePoint(0xe9)} N${String.fromCodePoint(0xfa)}${String.fromCodePoint(0xf1)}ez`;
      const { repo, runner } = await setup(name);
      const first = await dismissCheck(repo.dir, runner, CHECK, "2026-12-01");
      expect(first).toEqual({ kind: "saved", fileName: "jose-nunez.yaml" });
      const path = join(decisionsFolder(repo), "jose-nunez.yaml");
      expect(readFileSync(path, "utf8")).toContain("count: 1");
      const second = await dismissCheck(repo.dir, runner, CHECK, "2026-12-02");
      expect(second).toEqual({ kind: "saved", fileName: "jose-nunez.yaml" });
      const text = readFileSync(path, "utf8");
      expect(text).toContain("count: 2");
      expect(text).toContain("2026-12-02");
    },
  );

  it(
    "reads back through loadDecisions with the right count",
    { timeout: TIMEOUT },
    async () => {
      const { repo, runner } = await setup("Ada");
      await dismissCheck(repo.dir, runner, CHECK, "2026-12-01");
      await dismissCheck(repo.dir, runner, CHECK, "2026-12-01");
      const loaded = await loadDecisions(repo.dir);
      expect(loaded.warnings).toEqual([]);
      expect(loaded.writers).toEqual([
        {
          fileName: "ada.yaml",
          dismissals: [{ check: CHECK, count: 2, last: "2026-12-01" }],
        },
      ]);
    },
  );

  it(
    "says there is no writer name and writes nothing",
    { timeout: TIMEOUT },
    async () => {
      const { repo, runner } = await setup(undefined);
      const outcome = await dismissCheck(repo.dir, runner, CHECK, "2026-12-01");
      expect(outcome).toEqual({ kind: "no-writer-name" });
      expect(existsSync(join(repo.dir, ".tulis"))).toBe(false);
    },
  );

  it(
    "counts a name of only spaces as no name",
    { timeout: TIMEOUT },
    async () => {
      const { repo, runner } = await setup("   ");
      const outcome = await dismissCheck(repo.dir, runner, CHECK, "2026-12-01");
      expect(outcome).toEqual({ kind: "no-writer-name" });
      expect(existsSync(join(repo.dir, ".tulis"))).toBe(false);
    },
  );

  it(
    "refuses a file with errors and leaves it byte for byte",
    { timeout: TIMEOUT },
    async () => {
      const { repo, runner } = await setup("Ada");
      mkdirSync(decisionsFolder(repo), { recursive: true });
      const path = join(decisionsFolder(repo), "ada.yaml");
      const bad =
        "version: 1\ndismissals:\n  - check: Not A Check\n    count: 1\n";
      writeFileSync(path, bad);
      const outcome = await dismissCheck(repo.dir, runner, CHECK, "2026-12-01");
      expect(outcome.kind).toBe("refused");
      if (outcome.kind !== "refused") throw new Error("expected refused");
      expect(outcome.fileName).toBe("ada.yaml");
      expect(outcome.reason).not.toBe("");
      expect(readFileSync(path, "utf8")).toBe(bad);
    },
  );

  it("throws a TypeError for a bad check ID before git runs", async () => {
    const run = vi.fn<GitRunner["run"]>();
    const runner: GitRunner = { ...createGitRunner(git, tmpdir()), run };
    const root = tmpdir();
    for (const bad of [
      "",
      "term",
      "../x",
      "--help-me",
      "Term.Sign-in",
      "a.b.",
    ]) {
      await expect(
        dismissCheck(root, runner, bad, "2026-12-01"),
      ).rejects.toBeInstanceOf(TypeError);
    }
    expect(run).not.toHaveBeenCalled();
  });

  it(
    "turns a hostile name into a safe file inside the decisions folder",
    { timeout: TIMEOUT },
    async () => {
      const bidi = String.fromCodePoint(0x202e);
      for (const hostile of [
        "../../etc/x",
        "-rf --force",
        `${bidi}evil${bidi}`,
        "..",
        "con",
      ]) {
        const { repo, runner } = await setup(hostile);
        const outcome = await dismissCheck(
          repo.dir,
          runner,
          CHECK,
          "2026-12-01",
        );
        expect(outcome.kind).toBe("saved");
        if (outcome.kind !== "saved") throw new Error("expected saved");
        expect(isDecisionsFileName(outcome.fileName)).toBe(true);
        expect(readdirSync(decisionsFolder(repo))).toEqual([outcome.fileName]);
        expect(
          readdirSync(repo.dir)
            .filter((entry) => entry !== ".git")
            .sort(),
        ).toEqual([".tulis"]);
        expect(readdirSync(join(repo.dir, ".tulis"))).toEqual(["decisions"]);
      }
    },
  );
});
