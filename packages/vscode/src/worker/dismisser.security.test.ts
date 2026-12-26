import {
  existsSync,
  mkdirSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { createTestRepo, type TestRepo } from "@tulis/testkit";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createDismisser } from "./dismisser.js";
import { createFolderTurns } from "./folder-turns.js";
import type { DismissOutcome } from "./team-messages.js";

// Each dismissal reads the repo through git.
const SLOW = { timeout: 30_000 };

let repo: TestRepo;
let outside: string;

beforeEach(async () => {
  repo = await createTestRepo();
  await repo.commit({ message: "docs", files: { "docs/a.md": "# A\n" } });
  await repo.git(["config", "user.name", "Sam Lee"]);
  outside = join(dirname(repo.dir), "outside");
  mkdirSync(outside);
});

afterEach(() => {
  repo.cleanup();
});

async function dismiss(check: string): Promise<DismissOutcome> {
  const turns = createFolderTurns({ settled: () => Promise.resolve() });
  const dismisser = createDismisser({ gitPath: undefined }, turns, turns);
  const outcome = await dismisser.dismiss({ folder: repo.dir, check });
  await turns.run(repo.dir, () => Promise.resolve());
  return outcome;
}

describe("a repo that tries to move a dismissal", SLOW, () => {
  it.each([".tulis", ".tulis/decisions"])(
    "writes nothing outside when %s is a link",
    async (path) => {
      const link = join(repo.dir, ...path.split("/"));
      mkdirSync(dirname(link), { recursive: true });
      // A junction needs no special rights on Windows.
      symlinkSync(outside, link, "junction");
      // Writing through the link does leave the repo.
      writeFileSync(join(link, "control"), "x");
      expect(existsSync(join(outside, "control"))).toBe(true);
      rmSync(join(outside, "control"));

      const outcome = await dismiss("template.rewrite");

      expect(outcome).toEqual({ kind: "refused" });
      expect(readdirSync(outside)).toEqual([]);
    },
  );

  it("refuses a check with a path in it before writing", async () => {
    expect(await dismiss("../x.y")).toEqual({
      kind: "failed",
      problem: "other",
      errorName: "TypeError",
    });
    expect(existsSync(join(repo.dir, ".tulis"))).toBe(false);
    expect(existsSync(join(repo.dir, "x.y"))).toBe(false);
  });

  it("puts no text from a broken team file in the answer", async () => {
    repo.writeFile(".tulis/variants.yaml", "secret-words: [\n");
    expect(await dismiss("template.rewrite")).toEqual({
      kind: "failed",
      problem: "team-file",
      errorName: undefined,
      file: ".tulis/variants.yaml",
      path: join(repo.dir, ".tulis", "variants.yaml"),
      line: 2,
    });
  });
});
