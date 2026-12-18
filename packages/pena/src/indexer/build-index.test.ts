import { createTestRepo, type TestRepo } from "@tulis/testkit";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { readBlobEntry } from "../cache/blob-entries.js";
import { readManifest } from "../cache/manifests.js";
import { createCacheKey } from "../cache/cache-key.js";
import { findCacheLocation } from "../cache/cache-location.js";
import { openCache } from "../cache/open-cache.js";
import { DEFAULT_CONFIG } from "../config/config-defaults.js";
import type { TulisConfig } from "../config/config-types.js";
import type { VariantGroup } from "../config/variants-types.js";
import { findGit, type GitExecutable } from "../git/find-git.js";
import { createGitRunner, type GitRunner } from "../git/git-runner.js";
import { parseDocAnalysis } from "./analysis-entry.js";
import type { ScopeCounts, ValueCount } from "./aggregate.js";
import {
  buildIndex,
  type BuildIndexOptions,
  type BuiltIndex,
} from "./build-index.js";

const hooks = vi.hoisted(() => ({ failClose: false, failAnalyse: false }));

// Wraps the real analyser so a test can make it fail; off by default.
vi.mock("./doc-analyser.js", async (importOriginal) => {
  const original = await importOriginal<typeof import("./doc-analyser.js")>();
  return {
    ...original,
    createDocAnalyser: (
      options: Parameters<typeof original.createDocAnalyser>[0],
    ) => {
      const real = original.createDocAnalyser(options);
      return {
        analyse: (text: string, syntax: "markdown" | "mdx") =>
          hooks.failAnalyse
            ? Promise.reject(new Error("analyse failed"))
            : real.analyse(text, syntax),
        close: async () => {
          await real.close();
          if (hooks.failClose) throw new Error("close failed");
        },
      };
    },
  };
});

// Each test indexes a real repo through worker threads. Ubuntu CI runs these
// several times slower than a Mac, so each gets 60 seconds.
const T = 60_000;

const CONFIG: TulisConfig = {
  ...DEFAULT_CONFIG,
  include: ["docs/**/*.md", "docs/**/*.mdx"],
  docTypes: { frontmatterKey: "type", rules: [] },
};

const SIGN_IN: VariantGroup = {
  id: "sign-in",
  kind: "synonym",
  variants: ["sign in", "log in"],
  source: "team",
};

const CLI = "# Command line reference\n\nYou log in first. You log in again.\n";

const FILES: Readonly<Record<string, string>> = {
  "docs/guides/install.md":
    "---\ntype: guide\n---\n\n# Install the agent\n\n## Configure Kubernetes\n\n" +
    "You sign in with Kubernetes. Then run Kubernetes again. We like Kubernetes.\n",
  "docs/guides/upgrade.md":
    "---\ntype: guide\n---\n\n# Upgrade Agent Pools\n\n" +
    "You log in with Kubernetes. Then upgrade Kubernetes.\n",
  "docs/ref/cli.md": CLI,
  "docs/ref/copy.md": CLI,
  "docs/ref/broken.mdx": "<div",
  "docs/README.md": "# Readme\n",
  "docs/logo.png": "not a doc",
};

let git: GitExecutable;
let repos: TestRepo[] = [];

beforeAll(async () => {
  git = await findGit();
});

afterEach(() => {
  hooks.failClose = false;
  hooks.failAnalyse = false;
  for (const repo of repos) repo.cleanup();
  repos = [];
});

async function makeRepo(
  files: Readonly<Record<string, string>> = FILES,
): Promise<{ repo: TestRepo; runner: GitRunner }> {
  const repo = await createTestRepo();
  repos.push(repo);
  await repo.commit({ message: "docs", files });
  return { repo, runner: createGitRunner(git, repo.dir) };
}

function options(
  runner: GitRunner,
  extra: Partial<BuildIndexOptions> = {},
): BuildIndexOptions {
  // One worker by default: each worker thread takes seconds to load.
  return { runner, config: CONFIG, groups: [SIGN_IN], workers: 1, ...extra };
}

function valueCount(
  scope: ScopeCounts | undefined,
  dimension: string,
  value: string,
): ValueCount | undefined {
  return scope?.dimensions.get(dimension)?.get(value);
}

function simple(index: BuiltIndex): unknown {
  return {
    counts: index.counts,
    docs: index.docs,
    properNouns: [...index.properNouns],
  };
}

describe("the end-to-end fixture", () => {
  it("indexes the helper repo", { timeout: T }, async () => {
    const { runner } = await makeRepo();
    const progress: { done: number; total: number }[] = [];
    const index = await buildIndex(
      options(runner, { onProgress: (p) => progress.push(p) }),
    );
    expect(progress[0]).toEqual({ done: 0, total: 5 });
    expect(progress.at(-1)).toEqual({ done: 5, total: 5 });
    const dones = progress.map((p) => p.done);
    expect(dones).toEqual([...dones].sort((x, y) => x - y));
    // The manifest of the prod commit lists all five paths.
    const cache = await openCache(
      await findCacheLocation(runner),
      createCacheKey([SIGN_IN]),
    );
    const manifest = await readManifest(cache, index.prod.commit);
    if (manifest.kind !== "found") throw new Error("no manifest");
    expect([...manifest.value.files.keys()]).toEqual(
      index.docs.map((doc) => doc.path),
    );
    expect(index.stats).toEqual({
      docs: 5,
      blobs: 4,
      fromCache: 0,
      analysed: 4,
      skipped: 1,
      nonEnglish: 0,
      tooLarge: 0,
      missing: 0,
      sameContent: 1,
    });
    expect(index.warnings).toEqual([
      {
        kind: "skipped-doc",
        path: "docs/ref/broken.mdx",
        reason: "invalid-mdx",
        message: expect.any(String) as unknown,
        line: expect.any(Number) as unknown,
        column: expect.any(Number) as unknown,
      },
    ]);
    expect(index.moreWarnings).toBe(0);
    expect(index.cacheRebuilt).toBe(true);
    expect(index.properNouns.has("kubernetes")).toBe(true);

    const types = Object.fromEntries(
      index.docs.map((doc) => [doc.path, doc.docType]),
    );
    expect(types["docs/guides/install.md"]).toEqual({
      from: "frontmatter",
      type: "guide",
    });
    expect(types["docs/guides/upgrade.md"]).toEqual({
      from: "frontmatter",
      type: "guide",
    });
    expect(types["docs/ref/cli.md"]).toEqual({ from: "folder", type: "ref" });
    expect(types["docs/ref/copy.md"]).toEqual({
      from: "folder",
      type: "ref",
    });
    expect(index.docs.map((doc) => doc.outcome)).toEqual([
      "analysed",
      "analysed",
      "skipped",
      "analysed",
      "analysed",
    ]);
    expect(index.docs.map((doc) => doc.path)).toEqual([
      "docs/guides/install.md",
      "docs/guides/upgrade.md",
      "docs/ref/broken.mdx",
      "docs/ref/cli.md",
      "docs/ref/copy.md",
    ]);

    const { repo, docTypes, untypedDocs } = {
      repo: index.counts.repo,
      docTypes: index.counts.docTypes,
      untypedDocs: index.counts.untypedDocs,
    };
    expect(untypedDocs).toBe(0);
    const guide = docTypes.get("guide");
    const ref = docTypes.get("ref");
    expect([...docTypes.keys()]).toEqual(["guide", "ref"]);
    expect(guide?.assignedBy).toEqual({
      frontmatter: 2,
      folder: 0,
      rules: new Map(),
    });
    expect(ref?.assignedBy).toEqual({
      frontmatter: 0,
      folder: 2,
      rules: new Map(),
    });
    expect([repo.docs, guide?.docs, ref?.docs]).toEqual([4, 2, 2]);

    expect(valueCount(repo, "term.sign-in", "sign in")).toEqual({
      observations: 1,
      docs: 1,
      weight: 1,
    });
    expect(valueCount(repo, "term.sign-in", "log in")).toEqual({
      observations: 5,
      docs: 3,
      weight: 5,
    });
    expect(valueCount(guide, "term.sign-in", "sign in")).toEqual({
      observations: 1,
      docs: 1,
      weight: 1,
    });
    expect(valueCount(guide, "term.sign-in", "log in")).toEqual({
      observations: 1,
      docs: 1,
      weight: 1,
    });
    expect(valueCount(ref, "term.sign-in", "log in")).toEqual({
      observations: 4,
      docs: 2,
      weight: 4,
    });
    expect(valueCount(ref, "term.sign-in", "sign in")).toBeUndefined();

    const h1 = (scope: ScopeCounts | undefined, value: string) =>
      valueCount(scope, "heading.case.h1", value);
    expect(h1(repo, "sentence")).toEqual({
      observations: 3,
      docs: 3,
      weight: 3,
    });
    expect(h1(repo, "title")).toEqual({
      observations: 1,
      docs: 1,
      weight: 1,
    });
    expect(h1(guide, "sentence")).toEqual({
      observations: 1,
      docs: 1,
      weight: 1,
    });
    expect(h1(guide, "title")).toEqual({
      observations: 1,
      docs: 1,
      weight: 1,
    });
    expect(h1(ref, "sentence")).toEqual({
      observations: 2,
      docs: 2,
      weight: 2,
    });
    expect(h1(ref, "title")).toBeUndefined();
    for (const scope of [repo, guide, ref]) {
      expect(scope?.dimensions.has("heading.case.h2plus")).toBe(false);
    }
  });
});

describe("the cache", () => {
  it(
    "reuses entries on a second run and keeps the counts",
    { timeout: T },
    async () => {
      const { runner } = await makeRepo();
      const first = await buildIndex(options(runner));
      const second = await buildIndex(options(runner));
      expect(second.cacheRebuilt).toBe(false);
      expect(second.stats).toMatchObject({ fromCache: 4, analysed: 0 });
      expect(second.counts).toEqual(first.counts);
      expect(simple(second)).toEqual(simple(first));
      expect(second.warnings).toEqual(first.warnings);
    },
  );

  it(
    "analyses only the blob that a new commit changed",
    { timeout: T },
    async () => {
      const { repo, runner } = await makeRepo();
      await buildIndex(options(runner));
      await repo.commit({
        message: "edit",
        files: { "docs/ref/cli.md": CLI + "\nMore text here.\n" },
      });
      const third = await buildIndex(options(runner));
      expect(third.stats).toMatchObject({
        blobs: 5,
        fromCache: 4,
        analysed: 1,
      });
    },
  );

  it("starts over when the groups change", { timeout: T }, async () => {
    const { runner } = await makeRepo();
    await buildIndex(options(runner));
    const other: VariantGroup = {
      id: "set-up",
      kind: "synonym",
      variants: ["set up", "configure"],
      source: "team",
    };
    const next = await buildIndex(
      options(runner, { groups: [SIGN_IN, other] }),
    );
    expect(next.cacheRebuilt).toBe(true);
    expect(next.stats).toMatchObject({ fromCache: 0, analysed: 4 });
  });

  it(
    "changes the doc types for a new rule without analysing again",
    { timeout: T },
    async () => {
      const { runner } = await makeRepo();
      await buildIndex(options(runner));
      const config: TulisConfig = {
        ...CONFIG,
        docTypes: {
          frontmatterKey: "type",
          rules: [{ type: "cli", include: ["docs/ref/cli.md"] }],
        },
      };
      const next = await buildIndex(options(runner, { config }));
      expect(next.stats.analysed).toBe(0);
      const cli = next.counts.docTypes.get("cli");
      expect(cli?.docs).toBe(1);
      expect(cli?.assignedBy.rules).toEqual(new Map([[0, 1]]));
      expect(next.counts.docTypes.get("ref")?.docs).toBe(1);
      expect(
        next.docs.find((d) => d.path === "docs/ref/cli.md")?.docType,
      ).toEqual({ from: "rule", type: "cli", rule: 0 });
    },
  );

  it(
    "does not store a time-limit skip, so the next run analyses again",
    { timeout: T },
    async () => {
      // Two docs are enough: each time-out restarts the worker. A fast
      // machine can finish a doc inside one millisecond, and then its entry is
      // saved and reused; so everything below follows the docs that timed out.
      const { runner } = await makeRepo({
        "docs/guides/install.md": FILES["docs/guides/install.md"] ?? "",
        "docs/ref/cli.md": CLI,
      });
      const slow = await buildIndex(options(runner, { timeLimitMs: 1 }));
      expect(slow.warnings[0]).toMatchObject({ reason: "time-limit" });
      const timedOut = slow.warnings.flatMap((warning) =>
        warning.kind === "skipped-doc" && warning.reason === "time-limit"
          ? [warning.path]
          : [],
      );
      expect(timedOut.length).toBeGreaterThanOrEqual(1);
      const skipped = slow.docs.filter((doc) => doc.outcome === "skipped");
      expect(skipped.map((doc) => doc.path).sort()).toEqual(
        [...timedOut].sort(),
      );
      // Not stored at all (a stored time-limit entry would also be refused on
      // read, which would hide the mistake).
      const blobId = skipped[0]?.blobId ?? "";
      const cache = await openCache(
        await findCacheLocation(runner),
        createCacheKey([SIGN_IN]),
      );
      expect(await readBlobEntry(cache, blobId, parseDocAnalysis)).toEqual({
        kind: "missing",
      });
      const next = await buildIndex(options(runner));
      expect(next.stats).toMatchObject({
        fromCache: 2 - timedOut.length,
        analysed: timedOut.length,
      });
    },
  );

  it(
    "analyses the same bytes for each syntax and keeps the first entry",
    { timeout: T },
    async () => {
      // Valid Markdown, invalid MDX (an open brace): the syntax decides.
      const { runner } = await makeRepo({
        "docs/a.mdx": "# Same bytes\n\nYou log in {first.\n",
        "docs/b.md": "# Same bytes\n\nYou log in {first.\n",
      });
      const first = await buildIndex(options(runner));
      const cache = await openCache(
        await findCacheLocation(runner),
        createCacheKey([SIGN_IN]),
      );
      const blobId = first.docs[0]?.blobId ?? "";
      const stored = await readBlobEntry(cache, blobId, parseDocAnalysis);
      expect(stored).toMatchObject({
        kind: "found",
        value: { syntax: "mdx", kind: "skipped" },
      });
      // The saved-index shortcut would skip the entries this test is about.
      const second = await buildIndex(options(runner, { refresh: "full" }));
      for (const index of [first, second]) {
        expect(index.docs.map((d) => [d.path, d.syntax, d.outcome])).toEqual([
          ["docs/a.mdx", "mdx", "skipped"],
          ["docs/b.md", "markdown", "analysed"],
        ]);
        expect(index.stats).toMatchObject({ docs: 2, blobs: 1, skipped: 1 });
        expect(index.counts.repo.docs).toBe(1);
      }
      expect(second.stats.analysed).toBe(1);
      expect(second.counts).toEqual(first.counts);
    },
  );
});

describe("closing", () => {
  it(
    "rejects with a close failure when the work succeeded",
    { timeout: T },
    async () => {
      const { runner } = await makeRepo({ "docs/a.md": CLI });
      hooks.failClose = true;
      await expect(buildIndex(options(runner))).rejects.toThrow("close failed");
    },
  );

  it(
    "keeps the real error when the work failed and closing fails too",
    { timeout: T },
    async () => {
      const { runner } = await makeRepo({ "docs/a.md": CLI });
      hooks.failClose = true;
      hooks.failAnalyse = true;
      await expect(buildIndex(options(runner))).rejects.toThrow(
        "analyse failed",
      );
    },
  );
});

describe("options", () => {
  it(
    "gives equal counts with one worker and with three",
    { timeout: T },
    async () => {
      const one = await makeRepo();
      const three = await makeRepo();
      const a = await buildIndex(options(one.runner, { workers: 1 }));
      const b = await buildIndex(options(three.runner, { workers: 3 }));
      expect(b.counts).toEqual(a.counts);
      expect(b.docs).toEqual(a.docs);
    },
  );

  it("throws for a bad workers value before any git command", async () => {
    const calls: string[] = [];
    const runner: GitRunner = {
      git,
      repoDir: "/nowhere",
      run: () => {
        calls.push("run");
        return Promise.reject(new Error("no git"));
      },
      start: () => {
        calls.push("start");
        throw new Error("no git");
      },
    };
    for (const workers of [0, 17, 1.5]) {
      await expect(buildIndex(options(runner, { workers }))).rejects.toThrow(
        /workers/,
      );
    }
    expect(calls).toEqual([]);
  });
});
