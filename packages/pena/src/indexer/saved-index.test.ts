import {
  createTestRepo,
  expectFasterThan,
  type TestRepo,
} from "@tulis/testkit";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { DEFAULT_CONFIG } from "../config/config-defaults.js";
import type { TulisConfig } from "../config/config-types.js";
import { findGit, type GitExecutable } from "../git/find-git.js";
import { createGitRunner } from "../git/git-runner.js";
import type { DocTypeCounts, IndexCounts, ScopeCounts } from "./aggregate.js";
import { templateHash } from "../templates/count-templates.js";
import { buildIndex, type IndexedDoc } from "./build-index.js";
import {
  MAX_SAVED_LISTING_WARNINGS,
  parseSavedIndex,
  savedIndexData,
  SAVED_INDEX_VERSION,
  type SavedIndex,
} from "./saved-index.js";

const HASH = "ab".repeat(32);
const BLOB = "1".repeat(40);

// Real indexing starts a worker thread; give it room on slow CI.
const T = 60_000;

let git: GitExecutable;
let repos: TestRepo[] = [];

beforeAll(async () => {
  git = await findGit();
});

afterEach(() => {
  for (const repo of repos) repo.cleanup();
  repos = [];
});

function roundTrip(saved: SavedIndex): SavedIndex | undefined {
  return parseSavedIndex(
    JSON.parse(JSON.stringify(savedIndexData(saved))) as unknown,
  );
}

function scope(
  docs: number,
  dimensions: [string, [string, number, number][]][],
): ScopeCounts {
  return {
    docs,
    dimensions: new Map(
      dimensions.map(([name, values]) => [
        name,
        new Map(
          values.map(([value, observations, valueDocs]) => [
            value,
            { observations, docs: valueDocs },
          ]),
        ),
      ]),
    ),
    dimensionDocs: new Map(
      dimensions
        .map(([name]) => [name, 1] as const)
        .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)),
    ),
  };
}

describe("a real index", () => {
  it("round trips", { timeout: T }, async () => {
    const config: TulisConfig = {
      ...DEFAULT_CONFIG,
      include: ["docs/**/*.md", "docs/**/*.mdx", "*.md"],
      maxFileSize: 2000,
      docTypes: {
        frontmatterKey: "type",
        rules: [{ type: "cli", include: ["docs/ref/cli.md"] }],
      },
    };
    const repo = await createTestRepo();
    repos.push(repo);
    await repo.commit({
      message: "docs",
      files: {
        "docs/guides/install.md":
          "---\ntype: guide\n---\n\n# Install the agent\n\nYou sign in with Kubernetes.\n",
        "docs/ref/cli.md": "# Command line reference\n\nYou log in first.\n",
        "docs/ref/other.md": "# Other reference\n\nYou log in again.\n",
        "docs/ref/broken.mdx": "<div",
        "notes.md": "# Release notes\n\nYou log in first.\n",
        "docs/big.md": `# Big\n\n${"word ".repeat(1000)}\n`,
      },
    });
    const built = await buildIndex({
      runner: createGitRunner(git, repo.dir),
      config,
      groups: [],
      workers: 1,
    });
    const outcomes = new Set(built.docs.map((doc) => doc.outcome));
    expect(outcomes).toEqual(new Set(["analysed", "skipped", "too-large"]));
    const froms = new Set(built.docs.map((doc) => doc.docType?.from));
    expect(froms).toEqual(
      new Set(["frontmatter", "folder", "rule", "none", undefined]),
    );
    const saved: SavedIndex = {
      settingsHash: HASH,
      docs: built.docs,
      properNouns: [...built.properNouns].sort(),
      properNounForms: built.properNounForms,
      counts: built.counts,
      templates: built.templates,
      stats: built.stats,
      warnings: built.warnings,
      moreWarnings: built.moreWarnings,
      listingWarnings: [],
    };
    expect(roundTrip(saved)).toEqual(saved);
  });
});

describe("a hand-made index", () => {
  const docTypeCounts: DocTypeCounts = {
    ...scope(2, [["zeta", [["b", 2, 1]]]]),
    assignedBy: {
      frontmatter: 1,
      folder: 0,
      rules: new Map([
        [5, 1],
        [2, 3],
      ]),
    },
  };
  const counts: IndexCounts = {
    repo: scope(3, [
      [
        "words",
        [
          ["zebra", 3, 2],
          ["apple", 1, 1],
        ],
      ],
      ["alpha", [["x", 0, 0]]],
    ]),
    docTypes: new Map([
      ["zed", docTypeCounts],
      ["abc", { ...scope(0, []), assignedBy: docTypeCounts.assignedBy }],
    ]),
    untypedDocs: 1,
  };
  const docs: IndexedDoc[] = [
    {
      path: "a.md",
      blobId: BLOB,
      syntax: "markdown",
      outcome: "analysed",
      docType: { from: "frontmatter", type: "guide" },
    },
    {
      path: "b.mdx",
      blobId: BLOB,
      syntax: "mdx",
      outcome: "analysed",
      docType: { from: "rule", type: "cli", rule: 3 },
    },
    {
      path: "c.md",
      blobId: BLOB,
      syntax: "markdown",
      outcome: "analysed",
      docType: { from: "folder", type: "ref" },
    },
    {
      path: "d.md",
      blobId: BLOB,
      syntax: "markdown",
      outcome: "analysed",
      docType: { from: "none" },
    },
    {
      path: "e.md",
      blobId: BLOB,
      syntax: "markdown",
      outcome: "skipped",
      docType: undefined,
    },
    {
      path: "f.md",
      blobId: BLOB,
      syntax: "markdown",
      outcome: "too-large",
      docType: undefined,
    },
    {
      path: "g.md",
      blobId: BLOB,
      syntax: "markdown",
      outcome: "missing",
      docType: undefined,
    },
  ];
  const base: SavedIndex = {
    settingsHash: HASH,
    docs,
    properNouns: ["a", "b", "z"],
    properNounForms: new Map([
      ["a", "A"],
      ["z", "Z"],
    ]),
    counts,
    templates: { repo: new Map(), docTypes: new Map() },
    stats: {
      docs: 7,
      blobs: 1,
      fromCache: 0,
      analysed: 1,
      skipped: 1,
      nonEnglish: 0,
      tooLarge: 1,
      missing: 1,
      sameContent: 2,
    },
    warnings: [
      { kind: "skipped-entry", path: "l.md", reason: "symlink" },
      { kind: "skipped-entry", path: "l2.md", reason: "submodule" },
      { kind: "skipped-entry", path: "l3.md", reason: "unsafe-path" },
      { kind: "undecodable-name", path: "bad.md" },
      { kind: "too-large", path: "f.md", size: 99 },
      { kind: "missing-blob", path: "g.md" },
      {
        kind: "skipped-doc",
        path: "e.md",
        reason: "invalid-mdx",
        message: "oops",
        line: 1,
        column: 2,
      },
      {
        kind: "skipped-doc",
        path: "e.md",
        reason: "time-limit",
        message: undefined,
        line: undefined,
        column: undefined,
      },
      {
        kind: "extractor-problem",
        path: "a.md",
        extractorId: "x",
        problem: "threw",
        count: 1,
      },
    ],
    moreWarnings: 4,
    listingWarnings: null,
  };

  it("round trips with templates", () => {
    const text = "To begin, {SIGN_IN} to the {PRODUCT} portal.";
    const hash = templateHash(text);
    const withTemplates: SavedIndex = {
      ...base,
      templates: {
        repo: new Map([[hash, { text, uses: 5, docs: 3 }]]),
        docTypes: new Map([
          ["guides", new Map([[hash, { text, uses: 4, docs: 2 }]])],
        ]),
      },
    };
    expect(roundTrip(withTemplates)).toEqual(withTemplates);
  });

  it("round trips with null listing warnings", () => {
    expect(roundTrip(base)).toEqual(base);
  });

  it("round trips with listing warnings", () => {
    const saved: SavedIndex = {
      ...base,
      listingWarnings: [
        { kind: "undecodable-name", path: "q.md" },
        { kind: "skipped-entry", path: "a.md", reason: "symlink" },
      ],
    };
    expect(roundTrip(saved)).toEqual(saved);
  });

  it("keeps Map orders", () => {
    const parsed = roundTrip(base);
    expect([...(parsed?.counts.docTypes.keys() ?? [])]).toEqual(["zed", "abc"]);
    expect([...(parsed?.counts.repo.dimensions.keys() ?? [])]).toEqual([
      "words",
      "alpha",
    ]);
    expect([
      ...(parsed?.counts.repo.dimensions.get("words")?.keys() ?? []),
    ]).toEqual(["zebra", "apple"]);
    expect([
      ...(parsed?.counts.docTypes.get("zed")?.assignedBy.rules.keys() ?? []),
    ]).toEqual([5, 2]);
  });

  it("keeps properNounForms in key order", () => {
    const parsed = roundTrip(base);
    expect([...(parsed?.properNounForms ?? [])]).toEqual([
      ["a", "A"],
      ["z", "Z"],
    ]);
  });

  it("keeps dimensionDocs and sameContent", () => {
    const parsed = roundTrip(base);
    expect([...(parsed?.counts.repo.dimensionDocs ?? [])]).toEqual([
      ["alpha", 1],
      ["words", 1],
    ]);
    expect(parsed?.stats.sameContent).toBe(2);
  });

  it("reads a version 1 file as no saved index", () => {
    const data = JSON.parse(JSON.stringify(savedIndexData(base))) as Record<
      string,
      unknown
    >;
    data["version"] = 1;
    expect(parseSavedIndex(data)).toBeUndefined();
  });

  it("writes the current version", () => {
    expect(savedIndexData(base)).toMatchObject({
      version: SAVED_INDEX_VERSION,
    });
  });

  it("refuses to write a value it could not read back", () => {
    const warnings = Array.from(
      { length: MAX_SAVED_LISTING_WARNINGS + 1 },
      () => ({ kind: "undecodable-name", path: "x.md" }) as const,
    );
    expect(() =>
      savedIndexData({ ...base, listingWarnings: warnings }),
    ).toThrow(Error);
  });
});

describe("a large index", () => {
  it("parses 20,000 docs quickly", () => {
    const docs: IndexedDoc[] = Array.from({ length: 20_000 }, (_, index) => ({
      path: `docs/d${String(index).padStart(6, "0")}.md`,
      blobId: String(index).padStart(40, "0"),
      syntax: "markdown",
      outcome: "analysed",
      docType: { from: "folder", type: "docs" },
    }));
    const saved: SavedIndex = {
      settingsHash: HASH,
      docs,
      properNouns: [],
      properNounForms: new Map(),
      counts: { repo: scope(0, []), docTypes: new Map(), untypedDocs: 0 },
      templates: { repo: new Map(), docTypes: new Map() },
      stats: {
        docs: 20_000,
        blobs: 20_000,
        fromCache: 0,
        analysed: 20_000,
        skipped: 0,
        nonEnglish: 0,
        tooLarge: 0,
        missing: 0,
        sameContent: 0,
      },
      warnings: [],
      moreWarnings: 0,
      listingWarnings: [],
    };
    const data = JSON.parse(JSON.stringify(savedIndexData(saved))) as unknown;
    const parsed = parseSavedIndex(data);
    expect(parsed?.docs).toHaveLength(20_000);
    // Alone on a quiet Mac: about 8 ms. The limit is at least 20 times that.
    expectFasterThan(() => parseSavedIndex(data), 200, {
      label: "parse 20,000 docs",
      runs: 3,
    });
  });
});
