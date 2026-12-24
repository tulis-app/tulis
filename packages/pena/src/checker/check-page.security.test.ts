import { createTestRepo, type TestRepo } from "@tulis/testkit";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { DEFAULT_CONFIG } from "../config/config-defaults.js";
import type { TulisConfig } from "../config/config-types.js";
import { findGit } from "../git/find-git.js";
import type * as WarmUpModule from "../language/warm-up-tagger.js";
import { createGitRunner } from "../git/git-runner.js";
import { SafePathError } from "../paths/safe-path.js";
import { PREPARE_TIME_LIMIT_MS } from "../prepare/doc-preparer.js";
import type * as TimeLimitModule from "../prepare/time-limit.js";
import { buildIndex, type BuiltIndex } from "../indexer/build-index.js";
import { checkPage, type PageCheck } from "./check-page.js";
import type * as PageRewritesModule from "./page-rewrites.js";

/** What checkPage did before and around its time limit, in order. */
const steps = vi.hoisted(() => {
  const list: string[] = [];
  return list;
});
const rewrites = vi.hoisted(() => ({ neverEnd: false }));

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

vi.mock("./page-rewrites.js", async (importOriginal) => {
  const original = await importOriginal<typeof PageRewritesModule>();
  return {
    ...original,
    findPageRewrites: (
      ...args: Parameters<typeof original.findPageRewrites>
    ) => {
      while (rewrites.neverEnd) {
        // Stopped only by the time limit.
      }
      return original.findPageRewrites(...args);
    },
  };
});

// The setup indexes a real repo through a worker thread; give it 60 seconds.
const T = 60_000;

const LIMIT = 1000;
const CONFIG: TulisConfig = { ...DEFAULT_CONFIG, maxFileSize: LIMIT };

let repo: TestRepo;
let index: BuiltIndex;

beforeAll(async () => {
  repo = await createTestRepo();
  await repo.commit({
    message: "docs",
    files: { "guides/one.md": "# One\n\nText.\n" },
  });
  index = await buildIndex({
    runner: createGitRunner(await findGit(), repo.dir),
    config: CONFIG,
    groups: [],
    workers: 1,
  });
}, T);

afterAll(() => {
  repo.cleanup();
});

function check(
  path: string,
  text: string,
  syntax: "markdown" | "mdx" = "markdown",
): PageCheck {
  return checkPage({ index, config: CONFIG, groups: [], path, text, syntax });
}

/** A valid page of exactly `bytes` ASCII bytes. */
function padded(bytes: number): string {
  const head = "# Title\n\n";
  return head + "a".repeat(bytes - head.length);
}

describe("checkPage size limit", () => {
  it("returns too-large for text one byte over the limit, before parsing", () => {
    // Invalid MDX would be "skipped" if it were parsed.
    const text = "<Broken\n" + "a".repeat(LIMIT + 1 - "<Broken\n".length);
    expect(Buffer.byteLength(text, "utf8")).toBe(LIMIT + 1);
    expect(check("guides/new.mdx", text, "mdx")).toEqual({
      kind: "too-large",
      size: LIMIT + 1,
    });
  });

  it("analyses text of exactly the limit", () => {
    const text = padded(LIMIT);
    expect(Buffer.byteLength(text, "utf8")).toBe(LIMIT);
    expect(check("guides/new.md", text).kind).toBe("checked");
  });

  it("measures multi-byte characters in bytes, not characters", () => {
    const accent = String.fromCodePoint(0xe9);
    const over = accent.repeat(600);
    expect(over.length).toBeLessThan(LIMIT);
    expect(check("guides/new.md", over)).toEqual({
      kind: "too-large",
      size: 1200,
    });
    expect(check("guides/new.md", accent.repeat(500)).kind).toBe("checked");
  });
});

describe("checkPage paths", () => {
  const BAD_PATHS: readonly [string, string][] = [
    ["a parent segment", "../x.md"],
    ["a parent segment in the middle", "guides/../../x.md"],
    ["a leading slash", "/abs.md"],
    ["an empty segment", "a//b.md"],
    ["a trailing slash", "guides/"],
    ["a dot segment", "./x.md"],
    ["a backslash", "a\\b.md"],
    ["a control character", "guides/a\u0001b.md"],
    ["an empty path", ""],
  ];

  for (const [label, path] of BAD_PATHS) {
    it(`refuses ${label} without echoing the path`, () => {
      let thrown: unknown;
      try {
        check(path, "# Title\n\nText.\n");
      } catch (error) {
        thrown = error;
      }
      if (!(thrown instanceof SafePathError)) {
        throw new Error("expected a SafePathError");
      }
      expect(thrown.problem).toBe("bad-name");
      expect(thrown.message).not.toContain(path === "" ? "\u0000" : path);
    });
  }

  it("refuses a bad path before the size check", () => {
    expect(() => check("../x.md", "a".repeat(LIMIT + 1))).toThrow(
      SafePathError,
    );
  });

  it("accepts a name that looks like an option", () => {
    expect(check("--help.md", "# Title\n\nText.\n").kind).toBe("checked");
  });

  it("treats a __proto__ folder like any other doc type", () => {
    const result = check("__proto__/new.md", "# Title\n\nText.\n");
    if (result.kind !== "checked") throw new Error("expected checked");
    expect(result.docType).toEqual({ from: "folder", type: "__proto__" });
  });
});

describe("checkPage time limit", () => {
  // The parser's time grows with the square of the size of this page: several
  // seconds at this size, hours at the size limit.
  const CRAFTED = "> :::note\n".repeat(1600);
  const SHORT_MS = 200;

  function checkWithin(text: string, timeLimitMs?: number): PageCheck {
    return checkPage({
      index,
      config: DEFAULT_CONFIG,
      groups: [],
      path: "guides/new.md",
      text,
      syntax: "markdown",
      ...(timeLimitMs === undefined ? {} : { timeLimitMs }),
    });
  }

  it("skips a page that takes too long to read", { timeout: T }, () => {
    const started = performance.now();
    expect(checkWithin(CRAFTED, SHORT_MS)).toEqual({
      kind: "skipped",
      analysis: {
        kind: "skipped",
        syntax: "markdown",
        reason: "time-limit",
        message: undefined,
        line: undefined,
        column: undefined,
      },
    });
    expect(performance.now() - started).toBeLessThan(20 * SHORT_MS);
  });

  it("checks ordinary text of the same size under the normal limit", () => {
    const text = "Plain words here.\n".repeat(900).slice(0, CRAFTED.length);
    expect(text).toHaveLength(CRAFTED.length);
    expect(checkWithin(text).kind).toBe("checked");
  });
});

describe("checkPage and its one time limit", () => {
  function checkShortPage(timeLimitMs?: number): PageCheck {
    return checkPage({
      index,
      config: DEFAULT_CONFIG,
      groups: [],
      path: "guides/new.md",
      text: "# Title\n\nOpen the page.\n",
      syntax: "markdown",
      ...(timeLimitMs === undefined ? {} : { timeLimitMs }),
    });
  }

  it("warms the tagger up, then checks under the indexer's limit", () => {
    steps.length = 0;
    expect(checkShortPage().kind).toBe("checked");
    expect(steps).toEqual([
      "warm up",
      `limit ${String(PREPARE_TIME_LIMIT_MS)}`,
    ]);
  });

  it("stops work that comes after reading the page", { timeout: T }, () => {
    // Control: the page itself is read and checked well within the limit.
    expect(checkShortPage(2000).kind).toBe("checked");
    rewrites.neverEnd = true;
    try {
      expect(checkShortPage(2000)).toMatchObject({
        kind: "skipped",
        analysis: { reason: "time-limit" },
      });
    } finally {
      rewrites.neverEnd = false;
    }
  });
});
