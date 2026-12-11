import { writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  createTestRepo,
  expectFasterThan,
  expectLinearTime,
  type TestRepo,
} from "@tulis/testkit";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { DEFAULT_CONFIG } from "../config/config-defaults.js";
import { diffTrees, type TreeChange, type TreeDiff } from "../git/diff-tree.js";
import { findGit, type GitExecutable } from "../git/find-git.js";
import { createGitRunner } from "../git/git-runner.js";
import {
  listDocs,
  type DocListing,
  type DocListingWarning,
  type DocSelectionConfig,
} from "./list-docs.js";
import { refreshListing, type ListingBase } from "./refresh-listing.js";

const BAD = String.fromCodePoint(0xfffd);
const EMOJI = String.fromCodePoint(0x1f600);
const SUB_ID = "d".repeat(40);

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

async function newRepo(): Promise<TestRepo> {
  const repo = await createTestRepo();
  repos.push(repo);
  return repo;
}

type Mode = "100644" | "100755" | "120000" | "160000";
type Op =
  | { readonly path: string; readonly content: string; readonly mode?: Mode }
  | { readonly path: string; readonly remove: true };

/** Applies ops to the index only (so links and submodules survive) and commits. */
async function step(repo: TestRepo, message: string, ops: readonly Op[]) {
  for (const op of ops) {
    if ("remove" in op) {
      await repo.git(["update-index", "--force-remove", "--", op.path]);
      continue;
    }
    const mode = op.mode ?? "100644";
    let id = SUB_ID;
    if (mode !== "160000") {
      writeFileSync(join(repo.dir, "scratch.bin"), op.content);
      id = (await repo.git(["hash-object", "-w", "--", "scratch.bin"])).trim();
    }
    await repo.git([
      "update-index",
      "--add",
      "--replace",
      "--cacheinfo",
      `${mode},${id},${op.path}`,
    ]);
  }
  await repo.git(["commit", "-q", "--allow-empty", "-m", message]);
  return (await repo.git(["rev-parse", "HEAD"])).trim();
}

function baseOf(listing: DocListing): ListingBase {
  return {
    files: new Map(listing.docs.map((d) => [d.path, d.blobId])),
    warnings: listing.warnings,
  };
}

/** For each consecutive pair of commits, the refreshed listing equals a full listing. */
async function expectRefreshEqualsFull(
  repo: TestRepo,
  commits: readonly string[],
  config: DocSelectionConfig,
): Promise<DocListing[]> {
  const runner = createGitRunner(git, repo.dir);
  const listings: DocListing[] = [];
  for (const commit of commits) {
    listings.push(await listDocs(runner, commit, config));
  }
  for (let i = 1; i < commits.length; i += 1) {
    const from = commits[i - 1] ?? "";
    const to = commits[i] ?? "";
    const diff = await diffTrees(runner, from, to);
    const base = listings[i - 1];
    expect(base).toBeDefined();
    if (base === undefined) {
      continue;
    }
    expect(
      refreshListing(baseOf(base), diff, config),
      `step ${String(i)}`,
    ).toEqual(listings[i]);
  }
  return listings;
}

async function chain(
  repo: TestRepo,
  steps: readonly (readonly Op[])[],
): Promise<string[]> {
  const commits: string[] = [];
  for (const [i, ops] of steps.entries()) {
    commits.push(await step(repo, `step ${String(i)}`, ops));
  }
  return commits;
}

describe("refreshListing equals listDocs on real repos", () => {
  it("add, modify, delete, non-doc change and executable bit", async () => {
    const repo = await newRepo();
    const commits = await chain(repo, [
      [
        { path: "a.md", content: "a" },
        { path: "b.md", content: "b" },
        { path: "notes.txt", content: "t" },
      ],
      [{ path: "c.md", content: "c" }],
      [{ path: "a.md", content: "a2" }],
      [{ path: "b.md", remove: true }],
      [{ path: "notes.txt", content: "t2" }],
      [{ path: "a.md", content: "a2", mode: "100755" }],
      [{ path: "a.md", content: "a2", mode: "100644" }],
    ]);
    const listings = await expectRefreshEqualsFull(
      repo,
      commits,
      DEFAULT_CONFIG,
    );
    expect(listings[1]?.docs.map((d) => d.path)).toEqual([
      "a.md",
      "b.md",
      "c.md",
    ]);
  });

  it("renames, with and without an edit", async () => {
    const repo = await newRepo();
    const commits = await chain(repo, [
      [
        { path: "old.md", content: "same\n" },
        { path: "x.md", content: "x\n" },
      ],
      [
        { path: "old.md", remove: true },
        { path: "docs/new.md", content: "same\n" },
      ],
      [
        { path: "x.md", remove: true },
        { path: "y.md", content: "x edited\n" },
      ],
    ]);
    await expectRefreshEqualsFull(repo, commits, DEFAULT_CONFIG);
  });

  it("a doc moved into an excluded folder and back", async () => {
    const repo = await newRepo();
    const config = { ...DEFAULT_CONFIG, exclude: ["**/drafts/**"] };
    const commits = await chain(repo, [
      [
        { path: "a.md", content: "a" },
        { path: "keep.md", content: "k" },
      ],
      [
        { path: "a.md", remove: true },
        { path: "drafts/a.md", content: "a" },
      ],
      [
        { path: "drafts/a.md", remove: true },
        { path: "a.md", content: "a" },
      ],
    ]);
    const listings = await expectRefreshEqualsFull(repo, commits, config);
    expect(listings[1]?.docs.map((d) => d.path)).toEqual(["keep.md"]);
  });

  it("a file replaced by a symlink and back", async () => {
    const repo = await newRepo();
    const commits = await chain(repo, [
      [{ path: "a.md", content: "a" }],
      [{ path: "a.md", content: "target.md", mode: "120000" }],
      [{ path: "a.md", content: "a again" }],
    ]);
    const listings = await expectRefreshEqualsFull(
      repo,
      commits,
      DEFAULT_CONFIG,
    );
    expect(listings[1]?.warnings).toEqual([
      { kind: "skipped-entry", path: "a.md", reason: "symlink" },
    ]);
  });

  it("a symlink at a doc path added, retargeted and removed", async () => {
    const repo = await newRepo();
    const commits = await chain(repo, [
      [{ path: "a.md", content: "a" }],
      [{ path: "link.md", content: "a.md", mode: "120000" }],
      [{ path: "link.md", content: "other.md", mode: "120000" }],
      [{ path: "link.md", remove: true }],
    ]);
    const listings = await expectRefreshEqualsFull(
      repo,
      commits,
      DEFAULT_CONFIG,
    );
    expect(listings[2]?.warnings).toHaveLength(1);
    expect(listings[3]?.warnings).toEqual([]);
  });

  it("a submodule at a doc path added and removed", async () => {
    const repo = await newRepo();
    const commits = await chain(repo, [
      [{ path: "a.md", content: "a" }],
      [{ path: "sub.md", content: "", mode: "160000" }],
      [{ path: "sub.md", remove: true }],
      [{ path: "a.md", content: "", mode: "160000" }],
      [{ path: "a.md", content: "a back" }],
    ]);
    const listings = await expectRefreshEqualsFull(
      repo,
      commits,
      DEFAULT_CONFIG,
    );
    expect(listings[1]?.warnings).toEqual([
      { kind: "skipped-entry", path: "sub.md", reason: "submodule" },
    ]);
    expect(listings[2]?.warnings).toEqual([]);
  });

  it("a file replaced by a folder of the same name, and back", async () => {
    const repo = await newRepo();
    const commits = await chain(repo, [
      [{ path: "a.md", content: "a" }],
      [
        { path: "a.md", remove: true },
        { path: "a.md/x.md", content: "x" },
      ],
      [
        { path: "a.md/x.md", remove: true },
        { path: "a.md", content: "a2" },
      ],
    ]);
    await expectRefreshEqualsFull(repo, commits, DEFAULT_CONFIG);
  });

  it("an .md renamed to .mdx changes the syntax", async () => {
    const repo = await newRepo();
    const commits = await chain(repo, [
      [{ path: "a.md", content: "a" }],
      [
        { path: "a.md", remove: true },
        { path: "a.mdx", content: "a" },
      ],
      [
        { path: "a.mdx", remove: true },
        { path: "a.md", content: "a" },
      ],
    ]);
    const listings = await expectRefreshEqualsFull(
      repo,
      commits,
      DEFAULT_CONFIG,
    );
    expect(listings[1]?.docs.map((d) => d.syntax)).toEqual(["mdx"]);
  });

  it("keeps docs in byte order around a/, a-, a0 and astral names", async () => {
    const repo = await newRepo();
    const emoji = `${EMOJI}.md`;
    const high = `${String.fromCodePoint(0xffff)}.md`;
    const commits = await chain(repo, [
      [
        { path: "a.md", content: "1" },
        { path: "a/b.md", content: "2" },
      ],
      [
        { path: "a-b.md", content: "3" },
        { path: emoji, content: "4" },
      ],
      [
        { path: "a0.md", content: "5" },
        { path: high, content: "6" },
      ],
      [
        { path: "a/b.md", content: "2 edited" },
        { path: emoji, remove: true },
      ],
      [{ path: emoji, content: "back" }],
    ]);
    const listings = await expectRefreshEqualsFull(
      repo,
      commits,
      DEFAULT_CONFIG,
    );
    // Byte order puts the astral name after U+FFFF, unlike UTF-16 order.
    expect(listings[2]?.docs.map((d) => d.path)).toEqual([
      "a-b.md",
      "a.md",
      "a/b.md",
      "a0.md",
      high,
      emoji,
    ]);
  });

  it("a team include and exclude config", async () => {
    const repo = await newRepo();
    const config = {
      ...DEFAULT_CONFIG,
      include: ["docs/**/*.md"],
      exclude: ["docs/internal/**"],
    };
    const commits = await chain(repo, [
      [
        { path: "docs/a.md", content: "a" },
        { path: "docs/internal/b.md", content: "b" },
        { path: "other/c.md", content: "c" },
      ],
      [
        { path: "other/c.md", remove: true },
        { path: "docs/c.md", content: "c" },
        { path: "docs/internal/b.md", remove: true },
        { path: "docs/b.md", content: "b" },
      ],
      [{ path: "docs/link.md", content: "a.md", mode: "120000" }],
      [{ path: "other/link.md", content: "a.md", mode: "120000" }],
    ]);
    const listings = await expectRefreshEqualsFull(repo, commits, config);
    // A link outside the include globs gives no warning.
    expect(listings[3]?.warnings).toHaveLength(1);
  });

  it("an unsafe-path entry added and deleted", async () => {
    const repo = await newRepo();
    const bad = "bad\\name.md";
    const commits: string[] = [];
    let parent: string | undefined;
    for (const names of [["ok.md"], [bad, "ok.md"], ["ok.md"]]) {
      const blob = await blobOf(repo, `content of ${names.join()}`);
      const tree = await rawTree(repo, names, blob);
      const args = ["commit-tree", "-m", "raw"];
      if (parent !== undefined) {
        args.push("-p", parent);
      }
      parent = (await repo.git([...args, tree])).trim();
      commits.push(parent);
    }
    const listings = await expectRefreshEqualsFull(
      repo,
      commits,
      DEFAULT_CONFIG,
    );
    expect(listings[1]?.warnings).toEqual([
      { kind: "skipped-entry", path: bad, reason: "unsafe-path" },
    ]);
    expect(listings[2]?.warnings).toEqual([]);
  });
});

async function blobOf(repo: TestRepo, content: string): Promise<string> {
  writeFileSync(join(repo.dir, "payload.txt"), content);
  return (await repo.git(["hash-object", "-w", "--", "payload.txt"])).trim();
}

/** A flat raw tree (names git itself may refuse), all pointing at one blob. */
async function rawTree(
  repo: TestRepo,
  names: readonly string[],
  blobId: string,
): Promise<string> {
  const rawId = Buffer.from(blobId, "hex");
  const sorted = [...names].sort((a, b) =>
    Buffer.compare(Buffer.from(a), Buffer.from(b)),
  );
  const tree = Buffer.concat(
    sorted.flatMap((name) => [Buffer.from(`100644 ${name}\0`), rawId]),
  );
  writeFileSync(join(repo.dir, "tree.bin"), tree);
  return (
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
}

const ID_A = "a".repeat(40);
const ID_B = "b".repeat(40);

function diffOf(partial: Partial<TreeDiff>): TreeDiff {
  return { changes: [], skipped: [], paths: [], ...partial };
}

describe("refreshListing with hand-made diffs", () => {
  it("warns about a U+FFFD path when added and drops it when deleted", () => {
    const name = `bad${BAD}.md`;
    const added = refreshListing(
      { files: new Map(), warnings: [] },
      diffOf({
        changes: [{ path: name, kind: "added", newBlobId: ID_A }],
        paths: [name],
      }),
      DEFAULT_CONFIG,
    );
    expect(added.docs).toEqual([]);
    expect(added.warnings).toEqual([{ kind: "undecodable-name", path: name }]);

    const deleted = refreshListing(
      { files: new Map(), warnings: added.warnings },
      diffOf({
        changes: [{ path: name, kind: "deleted", oldBlobId: ID_A }],
        paths: [name],
      }),
      DEFAULT_CONFIG,
    );
    expect(deleted).toEqual({ docs: [], warnings: [] });
  });

  it("drops a base warning whose path is in paths and keeps the others", () => {
    const warnings: DocListingWarning[] = [
      { kind: "skipped-entry", path: "gone.md", reason: "symlink" },
      { kind: "skipped-entry", path: "stays.md", reason: "submodule" },
      { kind: "undecodable-name", path: `x${BAD}.md` },
    ];
    const result = refreshListing(
      { files: new Map(), warnings },
      diffOf({ paths: ["gone.md"] }),
      DEFAULT_CONFIG,
    );
    expect(result.warnings).toEqual([
      { kind: "skipped-entry", path: "stays.md", reason: "submodule" },
      { kind: "undecodable-name", path: `x${BAD}.md` },
    ]);
  });

  it("replaces a modified doc's blob and drops a deleted one", () => {
    const result = refreshListing(
      {
        files: new Map([
          ["a.md", ID_A],
          ["b.md", ID_A],
          ["c.md", ID_A],
        ]),
        warnings: [],
      },
      diffOf({
        changes: [
          { path: "a.md", kind: "modified", oldBlobId: ID_A, newBlobId: ID_B },
          { path: "b.md", kind: "deleted", oldBlobId: ID_A },
        ],
        paths: ["a.md", "b.md"],
      }),
      DEFAULT_CONFIG,
    );
    expect(result.docs).toEqual([
      { path: "a.md", blobId: ID_B, syntax: "markdown" },
      { path: "c.md", blobId: ID_A, syntax: "markdown" },
    ]);
  });

  it("ignores added files that are not docs and links outside the globs", () => {
    const result = refreshListing(
      { files: new Map(), warnings: [] },
      diffOf({
        changes: [{ path: "a.txt", kind: "added", newBlobId: ID_A }],
        skipped: [{ path: "l.txt", reason: "symlink" }],
        paths: ["a.txt", "l.txt"],
      }),
      DEFAULT_CONFIG,
    );
    expect(result).toEqual({ docs: [], warnings: [] });
  });

  it("leaves out a base doc the selector no longer selects", () => {
    const result = refreshListing(
      {
        files: new Map([
          ["a.md", ID_A],
          ["b.txt", ID_A],
        ]),
        warnings: [],
      },
      diffOf({}),
      DEFAULT_CONFIG,
    );
    expect(result.docs.map((d) => d.path)).toEqual(["a.md"]);
  });

  it("sorts docs and warnings in UTF-8 byte order", () => {
    const emoji = `${EMOJI}.md`;
    const high = `${String.fromCodePoint(0xffff)}.md`;
    const result = refreshListing(
      { files: new Map([[emoji, ID_A]]), warnings: [] },
      diffOf({
        changes: [{ path: high, kind: "added", newBlobId: ID_B }],
        skipped: [
          { path: emoji.replace(".md", "2.md"), reason: "symlink" },
          { path: high.replace(".md", "2.md"), reason: "symlink" },
        ],
        paths: [high],
      }),
      DEFAULT_CONFIG,
    );
    expect(result.docs.map((d) => d.path)).toEqual([high, emoji]);
    expect(result.warnings.map((w) => w.path)).toEqual([
      high.replace(".md", "2.md"),
      emoji.replace(".md", "2.md"),
    ]);
  });
});

describe("refreshListing speed", () => {
  // Alone on a quiet Mac: 20,000 base docs take about 180 ms (most of it the
  // glob match on each path). Limits are at least 20 times that.
  it("refreshes 20,000 base docs with 20 changes quickly", () => {
    const files = new Map<string, string>();
    for (let i = 0; i < 20_000; i += 1) {
      files.set(`docs/d${String(i).padStart(5, "0")}.md`, ID_A);
    }
    const changes: TreeChange[] = [];
    for (let i = 0; i < 20; i += 1) {
      changes.push({
        path: `docs/d${String(i * 500).padStart(5, "0")}.md`,
        kind: "modified",
        oldBlobId: ID_A,
        newBlobId: ID_B,
      });
    }
    const diff = diffOf({ changes, paths: changes.map((c) => c.path) });
    const refresh = (): DocListing =>
      refreshListing({ files, warnings: [] }, diff, DEFAULT_CONFIG);
    expect(refresh().docs).toHaveLength(20_000);
    expectFasterThan(refresh, 4_000, { label: "refreshListing" });
  });

  // The default excludes cost most of the time per doc; leaving them out keeps
  // the largest size cheap, so a quadratic step still stands out from it.
  const CHEAP_CONFIG = { ...DEFAULT_CONFIG, defaultExcludes: false };

  it("grows no faster than linear with the base size", () => {
    expectLinearTime({
      prepare: (size) => {
        const files = new Map<string, string>();
        for (let i = 0; i < size; i += 1) {
          files.set(`docs/d${String(i).padStart(6, "0")}.md`, ID_A);
        }
        const diff = diffOf({
          changes: [{ path: "docs/new.md", kind: "added", newBlobId: ID_B }],
          paths: ["docs/new.md"],
        });
        return () =>
          refreshListing({ files, warnings: [] }, diff, CHEAP_CONFIG);
      },
      // Alone on a quiet Mac, without the default excludes: probe 15 ms, sizes
      // 7, 25 and 90 ms at 40,000. Limits and floor are at least 20 times that.
      // Size 40,000 against 2,500 is 16 times the work, so a quadratic step
      // would be about 256 times slower and fails the growth check (the cheap
      // `docs.some` duplicate check takes about 6,000 ms at 40,000).
      probe: { size: 5_000, limitMs: 400 },
      sizes: [2_500, 10_000, 40_000],
      smallLimitMs: 200,
      largeLimitMs: 2_500,
      slack: 3,
      floorMs: 2_000,
    });
  });
});
