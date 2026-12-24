import { rmSync, existsSync } from "node:fs";
import { join } from "node:path";
import { createTestRepo, type TestRepo } from "@tulis/testkit";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { writeBlobEntry } from "../cache/blob-entries.js";
import { createCacheKey } from "../cache/cache-key.js";
import { findCacheLocation } from "../cache/cache-location.js";
import { openCache, type OpenCache } from "../cache/open-cache.js";
import { DEFAULT_CONFIG } from "../config/config-defaults.js";
import type { TulisConfig } from "../config/config-types.js";
import type { VariantGroup } from "../config/variants-types.js";
import { createBuiltInExtractors } from "../extract/built-in-extractors.js";
import { createExtractorRegistry } from "../extract/registry.js";
import { findGit } from "../git/find-git.js";
import { createGitRunner, type GitRunner } from "../git/git-runner.js";
import type * as BlobReaderModule from "../git/blob-reader.js";
import type * as AnalyseDocModule from "../indexer/analyse-doc.js";
import type * as WarmUpModule from "../language/warm-up-tagger.js";
import { analyseDoc } from "../indexer/analyse-doc.js";
import {
  buildIndex,
  type BuiltIndex,
  type IndexedDoc,
} from "../indexer/build-index.js";
import { SafePathError } from "../paths/safe-path.js";
import { PREPARE_TIME_LIMIT_MS } from "../prepare/doc-preparer.js";
import type * as TimeLimitModule from "../prepare/time-limit.js";
import { createTemplateTerms } from "../templates/build-templates.js";
import { loadProdCopy, type LoadProdCopyOptions } from "./prod-copy.js";
import { subtractDoc } from "./subtract-doc.js";

const probe = vi.hoisted(() => ({
  opened: 0,
  closed: 0,
  failAnalysis: false,
  failClose: false,
}));

/** What loadProdCopy did before and around its time limit, in order. */
const steps = vi.hoisted(() => {
  const list: string[] = [];
  return list;
});

vi.mock("../language/warm-up-tagger.js", async (importOriginal) => {
  const original = await importOriginal<typeof WarmUpModule>();
  return {
    warmUpTagger: () => {
      steps.push("warm up");
      original.warmUpTagger();
    },
  };
});

vi.mock("../prepare/time-limit.js", async (importOriginal) => {
  const original = await importOriginal<typeof TimeLimitModule>();
  return {
    runWithTimeLimit: <T>(run: () => T, timeLimitMs: number) => {
      steps.push(`limit ${String(timeLimitMs)}`);
      return original.runWithTimeLimit(run, timeLimitMs);
    },
  };
});

vi.mock("../git/blob-reader.js", async (importOriginal) => {
  const original = await importOriginal<typeof BlobReaderModule>();
  return {
    ...original,
    openBlobReader: (...args: Parameters<typeof original.openBlobReader>) => {
      const reader = original.openBlobReader(...args);
      probe.opened += 1;
      return {
        read: (id: string) => reader.read(id),
        close: async () => {
          probe.closed += 1;
          await reader.close();
          if (probe.failClose) throw new Error("close failed");
        },
      };
    },
  };
});

vi.mock("../indexer/analyse-doc.js", async (importOriginal) => {
  const original = await importOriginal<typeof AnalyseDocModule>();
  return {
    ...original,
    analyseDoc: (...args: Parameters<typeof original.analyseDoc>) => {
      if (probe.failAnalysis) throw new Error("analysis failed");
      return original.analyseDoc(...args);
    },
  };
});

// Each test indexes or reads a real repo through git; give each 60 seconds.
const T = 60_000;

const CONFIG: TulisConfig = { ...DEFAULT_CONFIG };
const GROUPS: VariantGroup[] = [
  {
    id: "sign-in",
    kind: "synonym",
    variants: ["log in", "login"],
    source: "team",
  },
];

function page(title: string, signIn: string): string {
  return `# ${title}\n\n## Next steps\n\nYou ${signIn} first.\n\nSee the list.\n`;
}

const TARGET = "guides/b.md";
const SHARED: Record<string, string> = {
  "guides/a.md": page("Install the agent", "log in"),
  "guides/c.md": page("Remove the agent", "log in"),
  "reference/x.md": page("Rate limits", "login"),
  "reference/y.md": page("Error codes", "login"),
  "notes.md": page("Some notes", "log in"),
  "broken.mdx": "<div",
};
const FILES: Record<string, string> = {
  ...SHARED,
  [TARGET]: page("Upgrade the agent", "login"),
};

let repo: TestRepo;
let withoutRepo: TestRepo;
let runner: GitRunner;
let cache: OpenCache;
let index: BuiltIndex;
let withoutIndex: BuiltIndex;

beforeAll(async () => {
  repo = await createTestRepo();
  await repo.commit({ message: "docs", files: FILES });
  runner = createGitRunner(await findGit(), repo.dir);
  index = await buildIndex({
    runner,
    config: CONFIG,
    groups: GROUPS,
    workers: 1,
  });
  cache = await openCache(
    await findCacheLocation(runner),
    createCacheKey(GROUPS),
  );
  withoutRepo = await createTestRepo();
  await withoutRepo.commit({ message: "docs", files: SHARED });
  withoutIndex = await buildIndex({
    runner: createGitRunner(await findGit(), withoutRepo.dir),
    config: CONFIG,
    groups: GROUPS,
    workers: 1,
  });
}, T);

afterAll(() => {
  repo.cleanup();
  withoutRepo.cleanup();
});

function docOf(path: string): IndexedDoc {
  const found = index.docs.find((doc) => doc.path === path);
  if (found === undefined) throw new Error("fixture doc missing: " + path);
  return found;
}

function entryFile(blobId: string): string {
  return join(
    repo.dir,
    ".git",
    "tulis",
    "cache",
    "blobs",
    blobId.slice(0, 2),
    `${blobId}.json`,
  );
}

function load(
  path: string,
  extra: Partial<LoadProdCopyOptions> = {},
): Promise<Awaited<ReturnType<typeof loadProdCopy>>> {
  return loadProdCopy({
    index,
    cache,
    runner,
    config: CONFIG,
    groups: GROUPS,
    path,
    ...extra,
  });
}

/** The index with one doc replaced. */
function withDoc(path: string, change: Partial<IndexedDoc>): BuiltIndex {
  return {
    ...index,
    docs: index.docs.map((doc) =>
      doc.path === path ? { ...doc, ...change } : doc,
    ),
  };
}

function found(result: Awaited<ReturnType<typeof loadProdCopy>>) {
  if (result.kind !== "found") {
    throw new Error("expected found, got " + JSON.stringify(result));
  }
  return result.copy;
}

const FAKE_BLOB = "1234567890abcdef1234567890abcdef12345678";

describe("loadProdCopy", () => {
  it("indexes the fixture as designed", () => {
    expect(docOf(TARGET).outcome).toBe("analysed");
    expect(docOf("broken.mdx").outcome).toBe("skipped");
    expect(existsSync(entryFile(docOf(TARGET).blobId))).toBe(true);
  });

  it(
    "carries the weight of the page's index entry",
    { timeout: T },
    async () => {
      expect(found(await load(TARGET)).weight).toBe(docOf(TARGET).weight);
      const weighted = withDoc(TARGET, { weight: 0.5 });
      expect(found(await load(TARGET, { index: weighted })).weight).toBe(0.5);
    },
  );

  it(
    "finds the copy from the cache entry; its counts are what the index added",
    { timeout: T },
    async () => {
      const copy = found(await load(TARGET));
      expect(copy.docType).toEqual(docOf(TARGET).docType);
      expect(copy.counts.get("heading.case.h1")?.get("sentence")).toBe(1);
      expect(subtractDoc(index.counts, copy)).toEqual(withoutIndex.counts);
    },
  );

  it(
    "re-analyses the blob when the entry is gone, with equal counts",
    { timeout: T },
    async () => {
      const before = found(await load(TARGET));
      const file = entryFile(docOf(TARGET).blobId);
      rmSync(file);
      probe.opened = 0;
      probe.closed = 0;
      const again = found(await load(TARGET));
      expect(again).toEqual(before);
      expect(subtractDoc(index.counts, again)).toEqual(withoutIndex.counts);
      expect(probe.opened).toBe(1);
      expect(probe.closed).toBe(1);
      // Nothing is written back to the cache.
      expect(existsSync(file)).toBe(false);
    },
  );

  it(
    "does not use an entry made for the other syntax",
    { timeout: T },
    async () => {
      const other = analyseDoc(
        "# Other Words Here\n\nTitle Case Words Everywhere.\n",
        "markdown",
        {
          registry: createExtractorRegistry(
            createBuiltInExtractors({ groups: GROUPS }),
          ),
          templateTerms: createTemplateTerms(GROUPS),
        },
      );
      const blobId = docOf("guides/a.md").blobId;
      await writeBlobEntry(cache, blobId, other);
      // Control: with the same syntax the entry is used.
      const used = found(await load("guides/a.md"));
      expect(used.counts.get("heading.case.h2plus")).toBeUndefined();
      // With the other syntax the blob is analysed again.
      const mdx = withDoc("guides/a.md", { syntax: "mdx" });
      probe.opened = 0;
      const again = found(await load("guides/a.md", { index: mdx }));
      expect(probe.opened).toBe(1);
      expect(again.counts.get("heading.case.h2plus")?.get("sentence")).toBe(1);
    },
  );

  it(
    "returns new-path for a path that is not in the index",
    { timeout: T },
    async () => {
      expect(await load("guides/new.md")).toEqual({
        kind: "none",
        reason: "new-path",
      });
      // The match is exact.
      expect(await load("Guides/b.md")).toEqual({
        kind: "none",
        reason: "new-path",
      });
    },
  );

  it(
    "returns not-counted for a doc the index skipped",
    { timeout: T },
    async () => {
      expect(await load("broken.mdx")).toEqual({
        kind: "none",
        reason: "not-counted",
      });
    },
  );

  it(
    "returns unavailable missing-object when git no longer has the blob",
    { timeout: T },
    async () => {
      const lost = withDoc("guides/c.md", { blobId: FAKE_BLOB });
      expect(await load("guides/c.md", { index: lost })).toEqual({
        kind: "unavailable",
        problem: "missing-object",
      });
    },
  );

  it(
    "returns unavailable too-large when the blob is over maxFileSize",
    { timeout: T },
    async () => {
      const blobId = docOf("reference/x.md").blobId;
      rmSync(entryFile(blobId), { force: true });
      const small = { ...CONFIG, maxFileSize: 10 };
      expect(await load("reference/x.md", { config: small })).toEqual({
        kind: "unavailable",
        problem: "too-large",
      });
    },
  );

  it(
    "returns unavailable skipped when analysing the blob again skips it",
    { timeout: T },
    async () => {
      const broken = docOf("broken.mdx");
      const index2 = withDoc("broken.mdx", {
        outcome: "analysed",
        docType: { from: "none" },
      });
      expect(broken.syntax).toBe("mdx");
      expect(await load("broken.mdx", { index: index2 })).toEqual({
        kind: "unavailable",
        problem: "skipped",
      });
    },
  );

  it(
    "closes the blob reader when analysis throws",
    { timeout: T },
    async () => {
      rmSync(entryFile(docOf("reference/y.md").blobId), { force: true });
      probe.opened = 0;
      probe.closed = 0;
      probe.failAnalysis = true;
      try {
        await expect(load("reference/y.md")).rejects.toThrow("analysis failed");
      } finally {
        probe.failAnalysis = false;
      }
      expect(probe.opened).toBe(1);
      expect(probe.closed).toBe(1);
    },
  );

  it(
    "keeps the result when closing the reader fails",
    { timeout: T },
    async () => {
      const lost = withDoc("guides/c.md", { blobId: FAKE_BLOB });
      probe.failClose = true;
      try {
        expect(await load("guides/c.md", { index: lost })).toEqual({
          kind: "unavailable",
          problem: "missing-object",
        });
      } finally {
        probe.failClose = false;
      }
    },
  );

  it(
    "keeps the analysis error when closing the reader also fails",
    { timeout: T },
    async () => {
      rmSync(entryFile(docOf("reference/y.md").blobId), { force: true });
      probe.failAnalysis = true;
      probe.failClose = true;
      try {
        await expect(load("reference/y.md")).rejects.toThrow("analysis failed");
      } finally {
        probe.failAnalysis = false;
        probe.failClose = false;
      }
    },
  );

  it("closes the blob reader for a missing blob", { timeout: T }, async () => {
    probe.opened = 0;
    probe.closed = 0;
    const lost = withDoc("guides/c.md", { blobId: FAKE_BLOB });
    await load("guides/c.md", { index: lost });
    expect(probe.opened).toBe(1);
    expect(probe.closed).toBe(1);
  });

  describe("bad paths", () => {
    const BAD = ["../a.md", "/a.md", "a//b.md", "a\\b.md", "", "a/./b.md"];
    function refusingRunner(): GitRunner {
      return {
        ...runner,
        run: () => {
          throw new Error("git was used");
        },
        start: () => {
          throw new Error("git was used");
        },
      };
    }
    const noCache: OpenCache = {
      location: { gitCommonDir: "/nonexistent/.git" },
      key: createCacheKey(GROUPS),
      rebuilt: false,
    };

    it.each(BAD)(
      "rejects %j with bad-name before any cache or git access",
      async (path) => {
        // The index lists the bad path, so only the path check can stop it.
        const listed: BuiltIndex = {
          ...index,
          docs: [{ ...docOf(TARGET), path }, ...index.docs],
        };
        const error: unknown = await loadProdCopy({
          index: listed,
          cache: noCache,
          runner: refusingRunner(),
          config: CONFIG,
          groups: GROUPS,
          path,
        }).then(
          () => undefined,
          (caught: unknown) => caught,
        );
        expect(error).toBeInstanceOf(SafePathError);
        expect(error).toMatchObject({ problem: "bad-name" });
      },
    );
  });
});

describe("loadProdCopy time limit", () => {
  // The parser's time grows with the square of the size of this page: several
  // seconds at this size, hours at the size limit.
  const CRAFTED = "> :::note\n".repeat(1600);
  const ORDINARY = "Plain words here.\n".repeat(900).slice(0, CRAFTED.length);
  const SHORT_MS = 200;

  /** The index, saying the page's prod copy is a blob holding `text`. */
  async function indexWith(name: string, text: string): Promise<BuiltIndex> {
    repo.writeFile(name, text);
    const blobId = (await repo.git(["hash-object", "-w", "--", name])).trim();
    return withDoc(TARGET, { blobId });
  }

  it(
    "gives up on a copy that takes too long to read",
    { timeout: T },
    async () => {
      const crafted = await indexWith("crafted.txt", CRAFTED);
      probe.opened = 0;
      probe.closed = 0;
      const started = performance.now();
      expect(
        await load(TARGET, { index: crafted, timeLimitMs: SHORT_MS }),
      ).toEqual({ kind: "unavailable", problem: "skipped" });
      expect(performance.now() - started).toBeLessThan(20 * SHORT_MS);
      expect(probe.closed).toBe(probe.opened);
    },
  );

  it(
    "reads ordinary text of the same size under the normal limit",
    { timeout: T },
    async () => {
      const ordinary = await indexWith("ordinary.txt", ORDINARY);
      expect(ORDINARY).toHaveLength(CRAFTED.length);
      expect((await load(TARGET, { index: ordinary })).kind).toBe("found");
    },
  );
});

describe("loadProdCopy and its time limit", () => {
  it(
    "warms the tagger up, then reads under the indexer's limit",
    { timeout: T },
    async () => {
      rmSync(entryFile(docOf(TARGET).blobId), { force: true });
      steps.length = 0;
      expect((await load(TARGET)).kind).toBe("found");
      expect(steps).toEqual([
        "warm up",
        `limit ${String(PREPARE_TIME_LIMIT_MS)}`,
      ]);
    },
  );
});
