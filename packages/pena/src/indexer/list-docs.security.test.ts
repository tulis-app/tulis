import { writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  createTestRepo,
  expectLinearTime,
  repeatToSize,
  type TestRepo,
} from "@tulis/testkit";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { DEFAULT_CONFIG, DEFAULT_EXCLUDES } from "../config/config-defaults.js";
import { findGit, type GitExecutable } from "../git/find-git.js";
import { createGitRunner } from "../git/git-runner.js";
import type { TreeListing } from "../git/list-tree.js";
import { selectDocs, listDocs } from "./list-docs.js";

const globCalls = vi.hoisted(() => ({ compiled: 0 }));

vi.mock("../globs/glob.js", async (importOriginal) => {
  const original = await importOriginal<typeof import("../globs/glob.js")>();
  return {
    ...original,
    compileGlob: (glob: string) => {
      globCalls.compiled += 1;
      return original.compileGlob(glob);
    },
  };
});

const T = 30_000;

describe("listDocs security", () => {
  let git: GitExecutable;
  const repos: TestRepo[] = [];

  beforeAll(async () => {
    git = await findGit();
  });

  afterEach(() => {
    for (const repo of repos.splice(0)) {
      repo.cleanup();
    }
  });

  it(
    "lists files named like flags as ordinary docs",
    async () => {
      const repo = await createTestRepo();
      repos.push(repo);
      const commit = await repo.commit({
        message: "flags",
        files: { "--output=x.md": "a", "-n.md": "b", "docs/ok.md": "c" },
      });
      // Control: git really stores these names.
      const plain = await repo.git(["ls-tree", "-r", "--name-only", commit]);
      expect(plain.split("\n")).toEqual(
        expect.arrayContaining(["--output=x.md", "-n.md"]),
      );
      const result = await listDocs(
        createGitRunner(git, repo.dir),
        commit,
        DEFAULT_CONFIG,
      );
      expect(result.docs.map((d) => d.path)).toEqual([
        "--output=x.md",
        "-n.md",
        "docs/ok.md",
      ]);
      expect(result.warnings).toEqual([]);
    },
    T,
  );

  it(
    "only warns about unsafe paths from a crafted tree",
    async () => {
      const repo = await createTestRepo();
      repos.push(repo);
      writeFileSync(join(repo.dir, "payload.txt"), "payload\n");
      const blobId = (
        await repo.git(["hash-object", "-w", "--", "payload.txt"])
      ).trim();
      const rawId = Buffer.from(blobId, "hex");
      const tree = Buffer.concat(
        ["docs/../x.md", ".git/y.md", "ok.md"].flatMap((name) => [
          Buffer.from(`100644 ${name}\0`),
          rawId,
        ]),
      );
      writeFileSync(join(repo.dir, "tree.bin"), tree);
      const treeId = (
        await repo.git([
          "hash-object",
          "-t",
          "tree",
          "-w",
          "--literally",
          "--",
          "tree.bin",
        ])
      ).trim();
      const commit = (
        await repo.git(["commit-tree", "-m", "crafted", treeId])
      ).trim();
      // Control: plain git lists the crafted names.
      const plain = await repo.git(["ls-tree", "-r", "--name-only", commit]);
      expect(plain.split("\n")).toEqual(
        expect.arrayContaining(["docs/../x.md", ".git/y.md", "ok.md"]),
      );
      const result = await listDocs(
        createGitRunner(git, repo.dir),
        commit,
        // The patterns would match these names if they were let through.
        { ...DEFAULT_CONFIG, include: ["**", "*"] },
      );
      expect(result.docs.map((d) => d.path)).toEqual(["ok.md"]);
      expect(result.warnings).toEqual([
        { kind: "skipped-entry", path: ".git/y.md", reason: "unsafe-path" },
        { kind: "skipped-entry", path: "docs/../x.md", reason: "unsafe-path" },
      ]);
    },
    T,
  );

  it("never lists an unsafe-path entry, even one that looks like a doc", () => {
    const listing: TreeListing = {
      files: [],
      skipped: [
        { path: "docs/../x.md", reason: "unsafe-path" },
        { path: "a/.git/b.md", reason: "unsafe-path" },
      ],
    };
    const result = selectDocs(listing, DEFAULT_CONFIG);
    expect(result.docs).toEqual([]);
    expect(result.warnings).toEqual([
      { kind: "skipped-entry", path: "a/.git/b.md", reason: "unsafe-path" },
      { kind: "skipped-entry", path: "docs/../x.md", reason: "unsafe-path" },
    ]);
  });

  it("matches a crafted many-star exclude in linear time", () => {
    // Guard for the glob matcher. A cheap quadratic scan added to selectDocs
    // fails the probe in about a second; a backtracking matcher would hang.
    const pattern = "**/" + "*".repeat(30) + "a/**/" + "*a".repeat(20) + "z.md";
    const config = { ...DEFAULT_CONFIG, exclude: [pattern] };
    expectLinearTime({
      prepare: (size) => {
        const path = repeatToSize("a/", size) + "b.md";
        const listing: TreeListing = {
          files: [{ path, blobId: "a".repeat(40), executable: false }],
          skipped: [],
        };
        return () => selectDocs(listing, config);
      },
      // Alone on a quiet Mac: probe (size 40,000) 37 ms, sizes 6, 23 and 88 ms.
      // Limits and floor are at least 20 times that. A scan of the whole path
      // from each of its characters takes about 4,000 ms at 40,000.
      probe: { size: 40_000, limitMs: 800 },
      sizes: [5000, 20_000, 80_000],
      smallLimitMs: 200,
      largeLimitMs: 1_800,
      slack: 4,
      floorMs: 1_800,
    });
  });

  it("compiles each pattern once per listing, not once per path", () => {
    const paths = Array.from(
      { length: 200 },
      (_, i) => `docs/p${String(i)}.md`,
    );
    const listing: TreeListing = {
      files: paths.map((path) => ({
        path,
        blobId: "a".repeat(40),
        executable: false,
      })),
      skipped: [{ path: "docs/link.md", reason: "symlink" }],
    };
    globCalls.compiled = 0;
    selectDocs(listing, DEFAULT_CONFIG);
    const first = globCalls.compiled;
    expect(first).toBe(DEFAULT_CONFIG.include.length + DEFAULT_EXCLUDES.length);
    globCalls.compiled = 0;
    selectDocs(
      { ...listing, files: listing.files.slice(0, 10) },
      DEFAULT_CONFIG,
    );
    expect(globCalls.compiled).toBe(first);
  });
});
