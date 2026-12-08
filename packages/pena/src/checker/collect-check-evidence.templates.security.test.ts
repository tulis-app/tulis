import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createTestRepo, type TestRepo } from "@tulis/testkit";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { DEFAULT_CONFIG } from "../config/config-defaults.js";
import type { TulisConfig } from "../config/config-types.js";
import { findGit, type GitExecutable } from "../git/find-git.js";
import { createGitRunner, type GitRunner } from "../git/git-runner.js";
import { buildIndex, type BuiltIndex } from "../indexer/build-index.js";
import { collectCheckEvidence } from "./collect-check-evidence.js";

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
const CONFIG: TulisConfig = {
  ...DEFAULT_CONFIG,
  docTypes: { frontmatterKey: "type", rules: [] },
};
const PAGE = "learn/page.md";

let git: GitExecutable;
const repos: TestRepo[] = [];

beforeAll(async () => {
  git = await findGit();
});

afterAll(() => {
  for (const repo of repos) repo.cleanup();
});

function doc(body: string, h2: string): string {
  return `# Title\n\n${body}\n\n## ${h2}\n`;
}

const FILES: Readonly<Record<string, string>> = {
  [PAGE]: doc("To begin, open the `page` and wait.", "Page heading"),
  "docs/a.md": doc("To begin, open the `a` and wait.", "Aaa one"),
  "docs/b.md": doc("To begin, open the `b` and wait.", "Bbb one"),
  "docs/c.md": doc("To begin, open the `c` and wait.", "Ccc one"),
};

async function setUp(): Promise<{
  repo: TestRepo;
  runner: GitRunner;
  index: BuiltIndex;
  hash: string;
}> {
  const repo = await createTestRepo();
  repos.push(repo);
  await repo.commit({ message: "c1", files: FILES });
  const runner = createGitRunner(git, repo.dir);
  const index = await buildIndex({
    runner,
    config: CONFIG,
    groups: [],
    workers: 1,
  });
  const found = [...index.templates.repo].find(([, count]) =>
    count.text.startsWith("To begin, open the"),
  );
  if (found === undefined) throw new Error("fixture template missing");
  return { repo, runner, index, hash: found[0] };
}

function collect(setup: {
  runner: GitRunner;
  index: BuiltIndex;
  hash: string;
}): ReturnType<typeof collectCheckEvidence> {
  return collectCheckEvidence({
    runner: setup.runner,
    groups: [],
    index: setup.index,
    pagePath: PAGE,
    requests: [],
    templates: { hashes: [setup.hash], maxFileSize: CONFIG.maxFileSize },
  });
}

describe("collectCheckEvidence templates and tampered cache entries", () => {
  it(
    "never reads outside the blob text, whatever the stored offsets say",
    { timeout: T },
    async () => {
      const setup = await setUp();
      const control = await collect(setup);
      expect(control.getTemplate(setup.hash)).toHaveLength(3);
      const target = setup.index.docs.find((d) => d.path === "docs/a.md");
      if (target === undefined) throw new Error("fixture doc missing");
      const file = join(
        setup.repo.dir,
        ".git",
        "tulis",
        "cache",
        "blobs",
        target.blobId.slice(0, 2),
        `${target.blobId}.json`,
      );
      const original = readFileSync(file, "utf8");
      // Offsets that pass the entry check but lie past the end of the text.
      const tampers = [
        /(",\d+,\[[\d,]*\],\d+,)\d+\]/g,
        /(",\d+,\[[\d,]*\],)\d+,\d+\]/g,
      ];
      const replacements = [
        (head: string): string => `${head}99999]`,
        (head: string): string => `${head}99998,99999]`,
      ];
      try {
        for (const [n, pattern] of tampers.entries()) {
          const damaged = original.replace(
            pattern,
            (_all, head: string) => replacements[n]?.(head) ?? head,
          );
          expect(damaged).not.toBe(original);
          writeFileSync(file, damaged);
          const evidence = await collect(setup);
          expect(evidence.getTemplate(setup.hash).map((l) => l.file)).toEqual([
            "docs/b.md",
            "docs/c.md",
          ]);
          expect(evidence.unavailableDocs).toBe(1);
        }
      } finally {
        writeFileSync(file, original);
      }
    },
  );

  it(
    "closes the reader when a read fails, counts the docs, and does not reject",
    { timeout: T },
    async () => {
      const setup = await setUp();
      reader.closed = 0;
      reader.failReads = true;
      try {
        const evidence = await collect(setup);
        expect(evidence.getTemplate(setup.hash)).toEqual([]);
        expect(evidence.unavailableDocs).toBe(3);
        expect(reader.closed).toBe(1);
      } finally {
        reader.failReads = false;
      }
      // Control: the same call without the failure gives examples.
      const fine = await collect(setup);
      expect(fine.getTemplate(setup.hash)).toHaveLength(3);
    },
  );
});
