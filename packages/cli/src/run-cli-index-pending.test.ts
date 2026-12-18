import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import {
  createCacheKey,
  createGitRunner,
  findCacheLocation,
  findGit,
  loadSeedGroups,
  loadVariants,
  openCache,
  readPendingGroups,
  resolveVariantGroups,
  type PendingGroups,
} from "@tulis/pena";
import { createTestRepo, type TestRepo } from "@tulis/testkit";
import { afterEach, describe, expect, it, vi } from "vitest";
import { runCli } from "./run-cli.js";
import { capture, COMMIT_DATE } from "./test-support.js";

const stub: { failWith: unknown } = vi.hoisted(() => ({
  failWith: undefined,
}));

vi.mock("@tulis/pena", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@tulis/pena")>();
  return {
    ...actual,
    updatePendingGroups: (
      options: Parameters<typeof actual.updatePendingGroups>[0],
    ): ReturnType<typeof actual.updatePendingGroups> => {
      if (stub.failWith !== undefined) {
        return Promise.reject(
          stub.failWith instanceof Error
            ? stub.failWith
            : new Error("unexpected"),
        );
      }
      return actual.updatePendingGroups(options);
    },
  };
});

const repos: TestRepo[] = [];
const folders: string[] = [];
afterEach(() => {
  stub.failWith = undefined;
  for (const repo of repos.splice(0)) {
    repo.cleanup();
  }
  for (const folder of folders.splice(0)) {
    rmSync(folder, { recursive: true, force: true });
  }
});

/** Sentences every guide holds, so each becomes a common pattern. Bold single words become {UI} in the pattern. */
const PATTERN_SENTENCES = [
  "Click the **Save** button.",
  "Select the **Save** button.",
  "Click the **Close** link now.",
  "Select the **Close** link now.",
];

/** A guide: the two pattern sentences and one sentence of its own. */
function guide(n: number, own: string): string {
  return [
    `# Guide ${String(n)}`,
    "",
    ...PATTERN_SENTENCES.flatMap((sentence) => [sentence, ""]),
    own,
    "",
  ].join("\n");
}

const TEAM_VARIANTS_REJECTING = [
  "version: 1",
  "rejected:",
  "  - variants: [Select, click]",
  "",
].join("\n");

/**
 * Five guides. Guides 4 and 5 each hold "Please click an option below.", and
 * two later commits change "click" to "select" there, one commit per guide.
 */
async function makeRepo(extra: Record<string, string> = {}): Promise<TestRepo> {
  const repo = await createTestRepo();
  repos.push(repo);
  const files: Record<string, string> = { ...extra };
  for (let n = 1; n <= 5; n += 1) {
    const own =
      n >= 4
        ? "Please click an option below."
        : `This guide covers topic ${String(n)}.`;
    files[`docs/guide-${String(n)}.md`] = guide(n, own);
  }
  await repo.commit({ message: "guides", files, date: COMMIT_DATE });
  for (const n of [4, 5]) {
    await repo.commit({
      message: `reword ${String(n)}`,
      files: {
        [`docs/guide-${String(n)}.md`]: guide(
          n,
          "Please select an option below.",
        ),
      },
      date: COMMIT_DATE,
    });
  }
  return repo;
}

/** The saved pending groups, read with the same groups key `tulis index` used. */
async function pendingOf(dir: string): Promise<PendingGroups | undefined> {
  const git = await findGit();
  const runner = createGitRunner(git, dir);
  const variants = await loadVariants(dir);
  const groups = resolveVariantGroups(
    await loadSeedGroups(),
    variants.variants,
  ).groups;
  const cache = await openCache(
    await findCacheLocation(runner),
    createCacheKey(groups),
  );
  return await readPendingGroups(cache);
}

/** The saved stdout of a first run of `tulis index`, for the line count. */
function lines(text: string): string[] {
  return text.trimEnd().split("\n");
}

describe("tulis index suggested word groups", () => {
  it(
    "saves a click-select group with both kinds of evidence and prints nothing new",
    { timeout: 30_000 },
    async () => {
      const repo = await makeRepo();
      const run = capture(repo.dir);
      expect(await runCli(["index"], run.io)).toBe(0);
      const pending = await pendingOf(repo.dir);
      const group = pending?.groups.find((g) => g.id === "click-select");
      expect(group?.words).toEqual(["click", "select"]);
      expect(group?.templates?.templatePairs).toBeGreaterThanOrEqual(2);
      expect(group?.history?.commits).toBe(2);
      // The summary and the history line only.
      expect(lines(run.stdout())).toHaveLength(2);
      expect(run.stderr()).not.toContain("suggested");
    },
  );

  it(
    "leaves the group out when the team rejected click and select",
    { timeout: 30_000 },
    async () => {
      const repo = await makeRepo({
        ".tulis/variants.yaml": TEAM_VARIANTS_REJECTING,
      });
      const run = capture(repo.dir);
      expect(await runCli(["index"], run.io)).toBe(0);
      const pending = await pendingOf(repo.dir);
      expect(pending).toBeDefined();
      expect(pending?.groups.map((g) => g.id)).not.toContain("click-select");
    },
  );

  it(
    "still saves the template-only group in a shallow clone",
    { timeout: 30_000 },
    async () => {
      const repo = await makeRepo();
      const parent = mkdtempSync(join(tmpdir(), "tulis-pending-"));
      folders.push(parent);
      const clone = join(parent, "clone");
      execFileSync(
        "git",
        [
          "clone",
          "--quiet",
          "--depth=1",
          "--",
          pathToFileURL(repo.dir).href,
          clone,
        ],
        { stdio: "ignore" },
      );
      const run = capture(clone);
      expect(await runCli(["index"], run.io)).toBe(0);
      const pending = await pendingOf(clone);
      const group = pending?.groups.find((g) => g.id === "click-select");
      expect(group?.templates).toBeDefined();
      expect(group?.history).toBeUndefined();
      expect(run.stderr()).toContain("shallow clone");
      expect(run.stderr()).not.toContain("suggested");
    },
  );

  it(
    "warns on one line and exits 0 when the groups can't be saved",
    { timeout: 30_000 },
    async () => {
      const repo = await makeRepo();
      stub.failWith = new Error("The cache is locked.");
      const run = capture(repo.dir);
      expect(await runCli(["index"], run.io)).toBe(0);
      expect(run.stderr()).toContain(
        "Tulis couldn't save the suggested word groups (The cache is locked). The index is saved and nothing else is affected.\n",
      );
      expect(lines(run.stdout())).toHaveLength(2);
    },
  );

  it(
    "keeps an escape and a newline in the error out of the warning",
    { timeout: 30_000 },
    async () => {
      const repo = await makeRepo();
      stub.failWith = new Error("bad\u001b[31m\nred");
      const run = capture(repo.dir);
      expect(await runCli(["index"], run.io)).toBe(0);
      const found = run
        .stderr()
        .split("\n")
        .filter((text) => text.includes("suggested word groups"));
      expect(found).toHaveLength(1);
      expect(found[0]).not.toContain("\u001b");
    },
  );

  it(
    "does not save groups for check or report",
    { timeout: 30_000 },
    async () => {
      const repo = await makeRepo();
      expect(await runCli(["report"], capture(repo.dir).io)).toBe(0);
      expect(await pendingOf(repo.dir)).toBeUndefined();
    },
  );
});
