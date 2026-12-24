import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import type { BuiltIndex, IndexedDoc, IndexWarning } from "@tulis/pena";
import { createTestRepo, type TestRepo } from "@tulis/testkit";
import { afterEach, describe, expect, it, vi } from "vitest";
import { indexJsonFields, type PendingOutcome } from "./commands/index-json.js";
import { runCli } from "./run-cli.js";
import { capture, COMMIT_DATE, repoWithDocs } from "./test-support.js";

interface Stub {
  history: Error | undefined;
  pending: Error | undefined;
}

const stub: Stub = vi.hoisted((): Stub => ({
  history: undefined,
  pending: undefined,
}));

vi.mock("@tulis/pena", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@tulis/pena")>();
  return {
    ...actual,
    runHistoryPass: (
      options: Parameters<typeof actual.runHistoryPass>[0],
    ): ReturnType<typeof actual.runHistoryPass> =>
      stub.history === undefined
        ? actual.runHistoryPass(options)
        : Promise.reject(stub.history),
    updatePendingGroups: (
      options: Parameters<typeof actual.updatePendingGroups>[0],
    ): ReturnType<typeof actual.updatePendingGroups> =>
      stub.pending === undefined
        ? actual.updatePendingGroups(options)
        : Promise.reject(stub.pending),
  };
});

const repos: TestRepo[] = [];
const folders: string[] = [];
afterEach(() => {
  stub.history = undefined;
  stub.pending = undefined;
  for (const repo of repos.splice(0)) {
    repo.cleanup();
  }
  for (const folder of folders.splice(0)) {
    rmSync(folder, { recursive: true, force: true });
  }
});

async function newRepo(): Promise<TestRepo> {
  const repo = await createTestRepo();
  repos.push(repo);
  return repo;
}

/** Runs `tulis index --format json` and returns the parsed object. */
async function indexJson(
  dir: string,
): Promise<{ readonly json: unknown; readonly stdout: string }> {
  const run = capture(dir);
  expect(await runCli(["index", "--format", "json"], run.io)).toBe(0);
  expect(run.stderr()).toBe("");
  const stdout = run.stdout();
  const json: unknown = JSON.parse(stdout);
  return { json, stdout };
}

async function headOf(repo: TestRepo): Promise<string> {
  return (await repo.git(["rev-parse", "HEAD"])).trim();
}

function skipped(file: string, reason: string, extra: object = {}) {
  return {
    file,
    reason,
    message: null,
    line: null,
    column: null,
    size: null,
    ...extra,
  };
}

const ENGLISH = "This page explains the setup.\n";

/** Two analysed docs with the same content, and one each of three ways out. */
async function outcomeRepo(): Promise<TestRepo> {
  const repo = await newRepo();
  await repo.commit({
    message: "docs",
    files: {
      ".tulis/config.yaml":
        'version: 1\nmaxFileSize: 1KB\ninclude:\n  - "**/*.md"\n  - "**/*.mdx"\n',
      "docs/bad.mdx": "# Bad\n\n<Note>\n",
      "docs/big.md": `# Big\n\n${"word ".repeat(400)}\n`,
      "docs/french.md": "---\nlang: fr\n---\n\n# Bonjour\n",
      "docs/guide/one.md": `# One\n\n${ENGLISH}`,
      "docs/guide/two.md": `# One\n\n${ENGLISH}`,
      "notes.md": `# Notes\n\n${ENGLISH}`,
    },
    date: COMMIT_DATE,
  });
  return repo;
}

const PENDING_NONE = { status: "saved", count: 0, overLimit: 0 };

describe("tulis index --format json", () => {
  it(
    "gives every fact about a repo with several outcomes",
    { timeout: 30_000 },
    async () => {
      const repo = await outcomeRepo();
      // Older git writes UTC as "+00:00"; Tulis always writes "Z".
      const date = (await repo.git(["log", "-1", "--format=%cI"]))
        .trim()
        .replace(/\+00:00$/, "Z");
      const { json } = await indexJson(repo.dir);
      expect(json).toEqual({
        schemaVersion: 1,
        tulisVersion: expect.any(String) as unknown,
        command: "index",
        elapsedMs: expect.any(Number) as unknown,
        warnings: [
          expect.stringMatching(
            /^Skipped docs\/bad\.mdx: MDX error/,
          ) as unknown,
          "Skipped docs/big.md: 2 KB, over the 1 KB limit (maxFileSize in .tulis/config.yaml)",
        ],
        prodBranch: "main",
        prodRef: "refs/heads/main",
        prodCommit: await headOf(repo),
        prodCommitDate: date,
        freshness: "full",
        cacheRebuilt: true,
        prunedFiles: 0,
        docs: {
          listed: 6,
          uniqueContents: 5,
          analysed: 4,
          fromCache: 0,
          sameContent: 1,
          skipped: 2,
          nonEnglish: 1,
          tooLarge: 1,
          missing: 0,
        },
        docTypes: [{ type: "docs", docs: 2 }],
        untypedDocs: 1,
        skippedDocs: [
          skipped("docs/bad.mdx", "invalid-mdx", {
            message: expect.any(String) as unknown,
            line: expect.any(Number) as unknown,
            column: expect.any(Number) as unknown,
          }),
          skipped("docs/big.md", "too-large", { size: 2008 }),
          skipped("docs/french.md", "non-english"),
        ],
        otherWarnings: [],
        moreWarnings: 0,
        history: {
          status: "read",
          continued: false,
          commitsListed: 1,
          reachedLimit: false,
          groupSwaps: 0,
          otherPairs: 0,
          evidence: {
            groups: [],
            pairs: [],
            pairsOverLimit: 0,
            inCode: 0,
            inMarkup: 0,
          },
        },
        suggestedPairs: PENDING_NONE,
      });
      // The run is counted in the local stats, as a text run is.
      const stats: unknown = JSON.parse(
        readFileSync(join(repo.dir, ".git", "tulis", "stats.json"), "utf8"),
      );
      expect(stats).toMatchObject({ lastIndex: { docs: 6 } });
    },
  );

  it(
    "carries the warnings text mode writes, and leaves text mode as it was",
    { timeout: 30_000 },
    async () => {
      const repo = await outcomeRepo();
      const text = capture(repo.dir);
      expect(await runCli(["index"], text.io)).toBe(0);
      const lines = text.stdout().split("\n");
      expect(lines[0]).toMatch(/^Indexed 6 docs on main in \d+\.\d s$/);
      expect(text.stdout()).not.toContain("schemaVersion");
      const errors = text.stderr().split("\n");
      expect(errors[0]).toBe("");
      const { json } = await indexJson(repo.dir);
      expect(json).toMatchObject({ warnings: errors.slice(1, -1) });
    },
  );

  it(
    "keeps a config warning when there is no prod branch",
    { timeout: 30_000 },
    async () => {
      const repo = await createTestRepo({ branch: "other" });
      repos.push(repo);
      await repo.commit({
        message: "docs",
        files: {
          ".tulis/config.yaml": "version: 1\nsurprise: true\n",
          "docs/a.md": ENGLISH,
        },
        date: COMMIT_DATE,
      });
      const run = capture(repo.dir);
      expect(await runCli(["index", "--format", "json"], run.io)).toBe(2);
      const warning = run.stderr().split("\n")[0] ?? "";
      expect(warning).toContain("surprise");
      const json: unknown = JSON.parse(run.stdout());
      expect(json).toMatchObject({
        command: "index",
        warnings: [warning],
        error: { code: "no-prod-branch" },
      });
    },
  );

  it.skipIf(process.platform === "win32")(
    "lists a link the listing left out",
    { timeout: 30_000 },
    async () => {
      const repo = await newRepo();
      repo.writeFile("docs/real.md", `# Real\n\n${ENGLISH}`);
      symlinkSync("real.md", join(repo.dir, "docs", "link.md"));
      await repo.commit({ message: "docs", date: COMMIT_DATE });
      const { json } = await indexJson(repo.dir);
      expect(json).toMatchObject({
        docs: { listed: 1 },
        skippedDocs: [skipped("docs/link.md", "symlink")],
      });
    },
  );

  it(
    "says why a shallow clone's history was not read",
    { timeout: 30_000 },
    async () => {
      const repo = await repoWithDocs(2);
      repos.push(repo);
      const parent = mkdtempSync(join(tmpdir(), "tulis-json-"));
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
      const { json } = await indexJson(clone);
      expect(json).toHaveProperty("history", {
        status: "skipped",
        reason: "shallow-clone",
      });
    },
  );

  it(
    "shows the history evidence on every run, without the doc's sentences",
    { timeout: 30_000 },
    async () => {
      const repo = await newRepo();
      const page = (signIn: string, thing: string) =>
        `# Setup\n\nTo ${signIn}, press the zyzzyva ${thing} now.\n`;
      await repo.commit({
        message: "one",
        files: {
          ".tulis/variants.yaml":
            'version: 1\ngroups:\n  - id: sign-in\n    kind: synonym\n    variants: ["log in", "login"]\n',
          "docs/a.md": page("login", "green button"),
        },
        date: COMMIT_DATE,
      });
      const two = await repo.commit({
        message: "two",
        files: { "docs/a.md": page("log in", "green button") },
        date: COMMIT_DATE,
      });
      const three = await repo.commit({
        message: "three",
        files: { "docs/a.md": page("log in", "blue switch") },
        date: COMMIT_DATE,
      });
      const newestDate = COMMIT_DATE.toISOString();
      const evidence = {
        groups: [
          {
            groupId: "sign-in",
            commits: 1,
            directions: [
              {
                from: "login",
                to: "log in",
                swaps: 1,
                commits: 1,
                newestDate,
              },
            ],
            examples: [{ commit: two, file: "docs/a.md", line: 3 }],
          },
        ],
        pairs: [
          {
            words: ["blue switch", "green button"],
            commits: 1,
            directions: [
              {
                from: "green button",
                to: "blue switch",
                swaps: 1,
                commits: 1,
                newestDate,
              },
            ],
            examples: [{ commit: three, file: "docs/a.md", line: 3 }],
          },
        ],
        pairsOverLimit: 0,
        inCode: 0,
        inMarkup: 0,
      };

      const first = await indexJson(repo.dir);
      expect(first.json).toHaveProperty("history", {
        status: "read",
        continued: false,
        commitsListed: 3,
        reachedLimit: false,
        groupSwaps: 1,
        otherPairs: 1,
        evidence,
      });
      const second = await indexJson(repo.dir);
      expect(second.json).toHaveProperty("history", {
        status: "read",
        continued: true,
        commitsListed: 0,
        reachedLimit: false,
        groupSwaps: 0,
        otherPairs: 0,
        evidence,
      });
      expect(first.stdout).not.toContain("zyzzyva");
      expect(second.stdout).not.toContain("zyzzyva");
    },
  );

  it(
    "reports a failed history read and a failed save, and exits 0",
    { timeout: 30_000 },
    async () => {
      const repo = await repoWithDocs(2, {
        ".tulis/config.yaml": "version: 1\nsurprise: true\n",
      });
      repos.push(repo);
      stub.history = new Error("The cache is locked.");
      stub.pending = new Error("The disk is full.");
      const { json } = await indexJson(repo.dir);
      const save =
        "Couldn't save the suggested word pairs (The disk is full). The index is saved.";
      // The repo note comes first, and like the rest it is not on stderr.
      expect(json).toMatchObject({
        warnings: [expect.stringContaining("surprise") as unknown, save],
      });
      expect(json).toHaveProperty("history", {
        status: "failed",
        message: "not read (The cache is locked). The index is saved.",
      });
      expect(json).toHaveProperty("suggestedPairs", {
        status: "failed",
        message: save,
      });
    },
  );

  it.skipIf(process.platform === "win32")(
    "gives odd paths and words back exactly",
    { timeout: 30_000 },
    async () => {
      const repo = await newRepo();
      const override = String.fromCodePoint(0x202e);
      const escape = String.fromCodePoint(27);
      const path = `docs/a "b" ${override}${escape}[31m.md`;
      const page = (word: string) => `# Setup\n\nOpen the ${word} page now.\n`;
      await repo.commit({
        message: "one",
        files: { [path]: page("toString") },
        date: COMMIT_DATE,
      });
      await repo.commit({
        message: "two",
        files: { [path]: page("constructor") },
        date: COMMIT_DATE,
      });
      const { json, stdout } = await indexJson(repo.dir);
      expect(json).toMatchObject({
        history: {
          evidence: {
            pairs: [
              {
                words: ["constructor", "tostring"],
                examples: [{ file: path }],
              },
            ],
          },
        },
      });
      expect(stdout).not.toContain(escape);
    },
  );
});

/** A hand-made index, for the outcomes a small repo can't produce. */
function builtIndex(
  docs: readonly IndexedDoc[],
  warnings: readonly IndexWarning[],
  moreWarnings: number,
): BuiltIndex {
  return {
    prod: {
      branch: "main",
      ref: "refs/heads/main",
      commit: "a".repeat(40),
      source: "local",
    },
    cacheRebuilt: false,
    docs,
    recency: { kind: "equal", reason: "unavailable" },
    properNouns: new Set(),
    properNounForms: new Map(),
    counts: {
      repo: { docs: 0, dimensions: new Map(), dimensionDocs: new Map() },
      docTypes: new Map(),
      untypedDocs: 0,
    },
    templates: { repo: new Map(), docTypes: new Map() },
    stats: {
      docs: docs.length,
      blobs: docs.length,
      fromCache: 0,
      analysed: 0,
      skipped: 0,
      nonEnglish: 0,
      tooLarge: 0,
      missing: 0,
      sameContent: 0,
    },
    warnings,
    moreWarnings,
    freshness: "full",
    pruned: { manifests: 1, savedIndexes: 2, blobs: 4 },
  };
}

function doc(
  path: string,
  outcome: IndexedDoc["outcome"],
  type?: string,
): IndexedDoc {
  return {
    path,
    blobId: "b".repeat(40),
    syntax: "markdown",
    outcome,
    docType:
      type === undefined
        ? outcome === "analysed"
          ? { from: "none" }
          : undefined
        : { from: "folder", type },
    weight: 1,
  };
}

function fieldsFor(
  index: BuiltIndex,
  pending: PendingOutcome = { kind: "failed", message: "no" },
) {
  return indexJsonFields({
    index,
    commitDate: "2026-01-01T12:00:00+00:00",
    history: { kind: "skipped", reason: "partial-clone" },
    pending,
  });
}

describe("indexJsonFields", () => {
  it("names each left-out doc and keeps other warnings apart", () => {
    const fields = fieldsFor(
      builtIndex(
        [
          doc("a.md", "analysed", "how-to"),
          doc("b.md", "missing"),
          doc("c.md", "skipped"),
          doc("d.md", "too-large"),
          doc("e.md", "analysed", "release"),
          doc("f.md", "analysed", "release"),
          doc("g.md", "analysed", "blog"),
        ],
        [
          { kind: "undecodable-name", path: "bad.md" },
          { kind: "missing-blob", path: "b.md" },
          {
            kind: "extractor-problem",
            path: "a.md",
            extractorId: "lists",
            problem: "too-many",
            count: 3,
          },
        ],
        0,
      ),
    );
    expect(fields.prunedFiles).toBe(7);
    expect(fields.docTypes).toEqual([
      { type: "release", docs: 2 },
      { type: "blog", docs: 1 },
      { type: "how-to", docs: 1 },
    ]);
    expect(fields.untypedDocs).toBe(0);
    expect(fields.skippedDocs).toEqual([
      skipped("b.md", "missing-blob"),
      skipped("bad.md", "undecodable-name"),
      skipped("c.md", "non-english"),
      skipped("d.md", "too-large"),
    ]);
    expect(fields.otherWarnings).toEqual([
      {
        kind: "extractor-problem",
        file: "a.md",
        extractorId: "lists",
        problem: "too-many",
        count: 3,
      },
    ]);
  });

  it("counts the warnings left out, and does not guess a reason then", () => {
    const fields = fieldsFor(
      builtIndex(
        [
          doc("b.md", "missing"),
          doc("c.md", "skipped"),
          doc("d.md", "too-large"),
        ],
        [],
        12,
      ),
    );
    expect(fields.skippedDocs).toEqual([
      skipped("b.md", "missing-blob"),
      skipped("c.md", "unknown"),
      skipped("d.md", "too-large"),
    ]);
    expect(fields.moreWarnings).toBe(12);
  });

  it("gives null for pruning that did not run", () => {
    const index = { ...builtIndex([], [], 0), pruned: undefined };
    expect(fieldsFor(index).prunedFiles).toBeNull();
  });

  it("counts the suggested pairs saved and those over the limit", () => {
    const pair = {
      id: "click-select",
      words: ["click", "select"],
      templates: undefined,
      history: undefined,
    } as const;
    const fields = fieldsFor(builtIndex([], [], 0), {
      kind: "saved",
      pending: { groups: [pair], overLimit: 4 },
    });
    expect(fields.suggestedPairs).toEqual({
      status: "saved",
      count: 1,
      overLimit: 4,
    });
  });
});
