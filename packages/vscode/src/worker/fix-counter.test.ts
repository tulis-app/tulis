import { mkdirSync, readFileSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { readStats, type LocalStats } from "@tulis/pena";
import { createTestRepo, type TestRepo } from "@tulis/testkit";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { CountEvent } from "./count-messages.js";
import { createFixCounter, recordCount } from "./fix-counter.js";
import { createFolderTurns } from "./folder-turns.js";
import { openFolder } from "./open-folder.js";
import { makeTurns } from "../test-support/turns.js";

// Each count reads the repo through git.
const SLOW = { timeout: 30_000 };

const TEAM_WORDS = `version: 1
groups:
  - id: acme-customer
    kind: synonym
    variants: [widget, gizmo]
    preferred: widget
`;

let repo: TestRepo;

beforeEach(async () => {
  repo = await createTestRepo();
  await repo.commit({
    message: "docs",
    files: { ".tulis/variants.yaml": TEAM_WORDS },
  });
});

afterEach(() => {
  repo.cleanup();
});

async function count(event: CountEvent, folder = repo.dir): Promise<void> {
  const counter = createFixCounter({ gitPath: undefined }, makeTurns());
  await counter.count({ folder, event });
}

function statsFile(): string {
  return join(repo.dir, ".git", "tulis", "stats.json");
}

async function stats(): Promise<LocalStats | undefined> {
  const read = await readStats({ gitCommonDir: join(repo.dir, ".git") });
  return read.kind === "found" ? read.stats : undefined;
}

describe("counting fixes", SLOW, () => {
  it("counts a preview", async () => {
    await count({ kind: "preview" });
    await count({ kind: "preview" });
    expect(await stats()).toMatchObject({ fixPreviews: 2, fixesSaved: 0 });
  });

  it("counts a save, and each fix for its check", async () => {
    const checks = ["template.rewrite", "heading.case.h1", "template.rewrite"];
    await count({ kind: "saved", checks });
    const found = await stats();
    expect(found?.fixesSaved).toBe(1);
    expect(found?.checks.get("template.rewrite")?.fixed).toBe(2);
  });

  it("counts a save with no checks as one saved fix", async () => {
    await count({ kind: "saved", checks: [] });
    expect(await stats()).toMatchObject({ fixesSaved: 1 });
  });

  it("counts a team's own word group without keeping its name", async () => {
    await count({ kind: "saved", checks: ["term.acme-customer"] });
    expect((await stats())?.teamGroups.fixed).toBe(1);
    expect(readFileSync(statsFile(), "utf8")).not.toContain("acme");
  });

  it("changes nothing when the stats can't be written", async () => {
    mkdirSync(statsFile(), { recursive: true });
    await expect(count({ kind: "preview" })).resolves.toBeUndefined();
    rmSync(statsFile(), { recursive: true });
    expect(await stats()).toBeUndefined();
  });

  it("never rejects when the place of the stats can't be found", async () => {
    const opened = await openFolder({ gitPath: undefined }, repo.dir);
    if (opened === undefined) throw new Error("no repo");
    const runner = {
      ...opened.repo.runner,
      run: () => Promise.reject(new Error("x")),
    };
    await expect(
      recordCount(runner, opened.seeds, { kind: "fix-preview" }),
    ).resolves.toBeUndefined();
  });

  it("does nothing outside a repo", async () => {
    const plain = join(dirname(repo.dir), "plain");
    mkdirSync(plain);
    await expect(count({ kind: "preview" }, plain)).resolves.toBeUndefined();
    expect(await stats()).toBeUndefined();
  });

  it("waits for the folder's turn", async () => {
    let release = (): void => undefined;
    const busy = new Promise<void>((resolve) => {
      release = resolve;
    });
    const turns = createFolderTurns({ settled: () => busy });
    const counted = createFixCounter({ gitPath: undefined }, turns).count({
      folder: repo.dir,
      event: { kind: "preview" },
    });
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(await stats()).toBeUndefined();
    release();
    await counted;
    expect(await stats()).toMatchObject({ fixPreviews: 1 });
  });

  it("never rejects when the turn fails", async () => {
    const turns = createFolderTurns({
      settled: () => Promise.reject(new Error("x")),
    });
    const counter = createFixCounter({ gitPath: undefined }, turns);
    await expect(
      counter.count({ folder: repo.dir, event: { kind: "preview" } }),
    ).resolves.toBeUndefined();
  });
});
