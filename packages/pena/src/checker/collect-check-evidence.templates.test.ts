import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { cloneTestRepo, createTestRepo, type TestRepo } from "@tulis/testkit";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { DEFAULT_CONFIG } from "../config/config-defaults.js";
import type { TulisConfig } from "../config/config-types.js";
import { findGit, type GitExecutable } from "../git/find-git.js";
import { createGitRunner, type GitRunner } from "../git/git-runner.js";
import { buildIndex, type BuiltIndex } from "../indexer/build-index.js";
import { collectCheckEvidence } from "./collect-check-evidence.js";
import type { CheckEvidenceRequest } from "./evidence-model.js";

const reader = vi.hoisted(() => ({ opened: 0, closed: 0, failReads: false }));

vi.mock("../git/blob-reader.js", async (importOriginal) => {
  const original =
    await importOriginal<typeof import("../git/blob-reader.js")>();
  return {
    ...original,
    openBlobReader: (
      ...args: Parameters<typeof original.openBlobReader>
    ): ReturnType<typeof original.openBlobReader> => {
      reader.opened += 1;
      const real = original.openBlobReader(...args);
      return {
        read: (id) =>
          reader.failReads
            ? Promise.reject(new Error("read failed"))
            : real.read(id),
        close: async () => {
          reader.closed += 1;
          await real.close();
        },
      };
    },
  };
});

// Each test indexes a real repo through a worker thread; give it 60 seconds.
const T = 60_000;
const BOM = String.fromCodePoint(0xfeff);
const CONFIG: TulisConfig = {
  ...DEFAULT_CONFIG,
  docTypes: { frontmatterKey: "type", rules: [] },
};
const PAGE = "learn/page.md";
const H2 = "heading.case.h2plus";

let git: GitExecutable;
const repos: TestRepo[] = [];

beforeAll(async () => {
  git = await findGit();
});

afterAll(() => {
  for (const repo of repos) repo.cleanup();
});

/** One doc: an optional type, a heading, and `body` as one paragraph. */
function doc(body: string, h2 = "Some heading", type?: string): string {
  const front = type === undefined ? "" : `---\ntype: ${type}\n---\n\n`;
  return `${front}# Title\n\n${body}\n\n## ${h2}\n`;
}

const SENTENCE = "To begin, open the `a` and wait.";

/** The same sentence pattern in every doc (each has its own code span). */
const FILES: Readonly<Record<string, string>> = {
  [PAGE]: doc("To begin, open the `page` and wait.", "Page heading"),
  "learn/a.md": doc(SENTENCE, "Aaa one", "guide"),
  "learn/b.md": doc(
    "Intro line here.\n\nTo begin,\nopen the   `b`\nand wait.",
    "Bbb one",
    "ref",
  ),
  "learn/c.md": BOM + doc("To begin, open the `c` and wait.", "Ccc one"),
  "docs/--odd name.md": doc("To begin, open the `odd` and wait.", "Odd one"),
  "docs/d.md": doc("To begin, open the `d` and wait.", "Ddd one", "guide"),
  "docs/e.md": doc("To begin, open the `e` and wait.", "Eee one", "ref"),
  "docs/f.md": doc("To begin, open the `f` and wait.", "Fff one"),
};

async function makeRepo(
  files: Readonly<Record<string, string>> = FILES,
): Promise<TestRepo> {
  const repo = await createTestRepo();
  repos.push(repo);
  await repo.commit({
    message: "c1",
    files,
    date: new Date(Date.UTC(2026, 1, 1)),
  });
  return repo;
}

async function indexRepo(
  repo: TestRepo,
  config: TulisConfig = CONFIG,
): Promise<{ runner: GitRunner; index: BuiltIndex; hash: string }> {
  const runner = createGitRunner(git, repo.dir);
  const index = await buildIndex({ runner, config, groups: [], workers: 1 });
  const found = [...index.templates.repo].find(([, count]) =>
    count.text.startsWith("To begin, open the"),
  );
  if (found === undefined) throw new Error("fixture template missing");
  return { runner, index, hash: found[0] };
}

function collect(
  setup: { runner: GitRunner; index: BuiltIndex },
  hashes: readonly string[],
  extra: {
    requests?: readonly CheckEvidenceRequest[];
    maxFileSize?: number;
  } = {},
): ReturnType<typeof collectCheckEvidence> {
  return collectCheckEvidence({
    runner: setup.runner,
    groups: [],
    index: setup.index,
    pagePath: PAGE,
    requests: extra.requests ?? [],
    templates: {
      hashes,
      maxFileSize: extra.maxFileSize ?? CONFIG.maxFileSize,
    },
  });
}

describe("collectCheckEvidence templates", () => {
  it(
    "with no Layer 1 requests, gives up to 5 examples in evidence order with the sentence as written",
    { timeout: T },
    async () => {
      const setup = await indexRepo(await makeRepo());
      const evidence = await collect(setup, [setup.hash]);
      const lines = evidence.getTemplate(setup.hash);
      expect(lines).toHaveLength(5);
      expect(lines.map((l) => l.file)).toEqual([
        "learn/a.md",
        "learn/b.md",
        "learn/c.md",
        "docs/--odd name.md",
        "docs/d.md",
      ]);
      expect(lines[3]).toEqual({
        file: "docs/--odd name.md",
        line: 3,
        text: "To begin, open the `odd` and wait.",
      });
      expect(evidence.unavailableDocs).toBe(0);
    },
  );

  it(
    "keeps Markdown and soft wraps, reads after a BOM, ignores doc types, and never uses the page",
    { timeout: T },
    async () => {
      const setup = await indexRepo(await makeRepo());
      const evidence = await collect(setup, [setup.hash]);
      const all = await collectCheckEvidence({
        runner: setup.runner,
        groups: [],
        index: setup.index,
        pagePath: "elsewhere.md",
        requests: [],
        templates: { hashes: [setup.hash], maxFileSize: CONFIG.maxFileSize },
      });
      expect(evidence.getTemplate(setup.hash).map((l) => l.file)).not.toContain(
        PAGE,
      );
      // Control: for another page path the page's own copy is a candidate.
      expect(all.getTemplate(setup.hash).length).toBeGreaterThan(0);
      const texts = new Map<string, string>();
      for (const file of ["learn/b.md", "learn/c.md", "learn/a.md"]) {
        const small = await collectCheckEvidence({
          runner: setup.runner,
          groups: [],
          index: {
            ...setup.index,
            docs: setup.index.docs.filter((d) => d.path === file),
          },
          pagePath: PAGE,
          requests: [],
          templates: { hashes: [setup.hash], maxFileSize: CONFIG.maxFileSize },
        });
        texts.set(file, small.getTemplate(setup.hash)[0]?.text ?? "none");
      }
      expect(texts.get("learn/b.md")).toBe("To begin, open the `b` and wait.");
      expect(texts.get("learn/c.md")).toBe("To begin, open the `c` and wait.");
      expect(texts.get("learn/a.md")).toBe(SENTENCE);
    },
  );

  it(
    "opens no blob reader when no template is asked for",
    { timeout: T },
    async () => {
      const setup = await indexRepo(await makeRepo());
      reader.opened = 0;
      await collect(setup, []);
      await collectCheckEvidence({
        runner: setup.runner,
        groups: [],
        index: setup.index,
        pagePath: PAGE,
        requests: [],
      });
      expect(reader.opened).toBe(0);
      const none = await collect(setup, ["f".repeat(64)]);
      expect(none.getTemplate("f".repeat(64))).toEqual([]);
      expect(reader.opened).toBe(0);
    },
  );

  it(
    "leaves Layer 1 evidence unchanged when templates are asked for too",
    { timeout: T },
    async () => {
      const setup = await indexRepo(await makeRepo());
      const request: CheckEvidenceRequest = {
        dimension: H2,
        value: "sentence",
        scope: { kind: "repo", reason: "doc-type-not-in-prod" },
      };
      const without = await collectCheckEvidence({
        runner: setup.runner,
        groups: [],
        index: setup.index,
        pagePath: PAGE,
        requests: [request],
      });
      const both = await collect(setup, [setup.hash], { requests: [request] });
      expect(both.get(request)).toEqual(without.get(request));
      expect(both.get(request)).toHaveLength(5);
      expect(both.getTemplate(setup.hash)).toHaveLength(5);
    },
  );

  it(
    "skips a doc whose stored offsets do not fit its text, counts it, and takes the next doc",
    { timeout: T },
    async () => {
      const repo = await makeRepo();
      const setup = await indexRepo(repo);
      const first = setup.index.docs.find(
        (d) => d.path === "docs/--odd name.md",
      );
      if (first === undefined) throw new Error("fixture doc missing");
      const file = join(
        repo.dir,
        ".git",
        "tulis",
        "cache",
        "blobs",
        first.blobId.slice(0, 2),
        `${first.blobId}.json`,
      );
      const original = readFileSync(file, "utf8");
      // Each stored template ends with `,start,end]`: push every end far past the text.
      const damaged = original.replace(
        /(",\d+,\[[\d,]*\],\d+,)\d+\]/g,
        (_all, head: string) => `${head}99999]`,
      );
      expect(damaged).not.toBe(original);
      writeFileSync(file, damaged);
      try {
        const evidence = await collect(setup, [setup.hash]);
        expect(evidence.getTemplate(setup.hash).map((l) => l.file)).toEqual([
          "learn/a.md",
          "learn/b.md",
          "learn/c.md",
          "docs/d.md",
          "docs/e.md",
        ]);
        expect(evidence.unavailableDocs).toBe(1);
      } finally {
        writeFileSync(file, original);
      }
    },
  );

  it(
    "skips a blob larger than maxFileSize and counts it",
    { timeout: T },
    async () => {
      const big = doc(`${"Padding words here. ".repeat(40)}\n\n${SENTENCE}`);
      const files = { ...FILES, "docs/big.md": big };
      const setup = await indexRepo(await makeRepo(files));
      const limit = Buffer.byteLength(big) - 1;
      const evidence = await collect(setup, [setup.hash], {
        maxFileSize: limit,
      });
      const names = evidence.getTemplate(setup.hash).map((l) => l.file);
      expect(names).not.toContain("docs/big.md");
      expect(names).toHaveLength(5);
      expect(evidence.unavailableDocs).toBe(1);
      // Control: with a bigger limit the doc is an example.
      const roomy = await collect(setup, [setup.hash], {
        maxFileSize: limit + 1,
      });
      expect(roomy.getTemplate(setup.hash).map((l) => l.file)).toContain(
        "docs/big.md",
      );
      expect(roomy.unavailableDocs).toBe(0);
    },
  );

  it(
    "works on a clone whose docs were never read from the cache",
    { timeout: T },
    async () => {
      const source = await makeRepo();
      const clone = await cloneTestRepo(source);
      repos.push(clone);
      const setup = await indexRepo(clone);
      const evidence = await collect(setup, [setup.hash]);
      expect(evidence.getTemplate(setup.hash)).toHaveLength(5);
    },
  );
});
