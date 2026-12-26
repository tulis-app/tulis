import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { createTestRepo, type TestRepo } from "@tulis/testkit";
import { afterEach, describe, expect, it } from "vitest";
import { allTurnsDone, makeTurns } from "../test-support/turns.js";
import { createPairAnswerer } from "./pair-answerer.js";

const SLOW = { timeout: 30_000 };

const repos: TestRepo[] = [];

afterEach(async () => {
  await allTurnsDone();
  for (const repo of repos.splice(0)) repo.cleanup();
});

function save(request: ReturnType<typeof give>) {
  const parts = [makeTurns(), makeTurns()] as const;
  return createPairAnswerer({ gitPath: undefined }, ...parts).answer(request);
}

async function makeRepo(): Promise<TestRepo> {
  const repo = await createTestRepo({ branch: "main" });
  repos.push(repo);
  await repo.commit({ message: "docs", files: { "docs/a.md": "# A\n" } });
  mkdirSync(join(repo.dir, ".git/tulis"), { recursive: true });
  const pair = {
    id: "press-tap",
    words: ["press", "tap"],
    templates: { templatePairs: 2, docs: 3, examples: [] },
    history: null,
  };
  writeFileSync(
    join(repo.dir, ".git/tulis/pending.json"),
    JSON.stringify({ groups: [pair], overLimit: 0 }),
  );
  return repo;
}

function give(repo: TestRepo, answer: "yes" | "no") {
  const words = ["press", "tap"] as const;
  return { folder: repo.dir, pair: "press-tap", words, answer };
}

const TEAM = "version: 1\n";

describe("createPairAnswerer with links out of the repo", () => {
  it.each(["yes", "no"] as const)(
    "writes nothing through a linked .tulis folder for %s",
    SLOW,
    async (answer) => {
      const repo = await makeRepo();
      const outside = join(dirname(repo.dir), "outside");
      mkdirSync(outside);
      // A junction works on Windows without extra rights.
      symlinkSync(outside, join(repo.dir, ".tulis"), "junction");

      expect((await save(give(repo, answer))).kind).not.toBe("saved");
      expect(readdirSync(outside)).toStrictEqual([]);
      // Without the check, the same path does lead outside.
      writeFileSync(join(repo.dir, ".tulis/variants.yaml"), TEAM);
      expect(existsSync(join(outside, "variants.yaml"))).toBe(true);
    },
  );

  it.skipIf(process.platform === "win32").each(["yes", "no"] as const)(
    "writes nothing through a linked team file for %s",
    SLOW,
    async (answer) => {
      const repo = await makeRepo();
      const outside = join(dirname(repo.dir), "outside.yaml");
      writeFileSync(outside, TEAM);
      mkdirSync(join(repo.dir, ".tulis"));
      symlinkSync(outside, join(repo.dir, ".tulis/variants.yaml"));

      expect((await save(give(repo, answer))).kind).not.toBe("saved");
      expect(readFileSync(outside, "utf8")).toBe(TEAM);
      writeFileSync(join(repo.dir, ".tulis/variants.yaml"), "changed");
      expect(readFileSync(outside, "utf8")).toBe("changed");
    },
  );

  it("sends no text from a broken team file", SLOW, async () => {
    const repo = await makeRepo();
    repo.writeFile(".tulis/variants.yaml", "version: 1\nsecretword: [\n");
    const outcome = await save(give(repo, "yes"));
    expect(outcome).toStrictEqual({
      kind: "failed",
      problem: "team-file",
      errorName: undefined,
      file: ".tulis/variants.yaml",
      path: join(repo.dir, ".tulis", "variants.yaml"),
      line: 3,
    });
  });
});
