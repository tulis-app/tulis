import { createTestRepo, type TestRepo } from "@tulis/testkit";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createCacheKey } from "../cache/cache-key.js";
import { findCacheLocation } from "../cache/cache-location.js";
import { openCache, type OpenCache } from "../cache/open-cache.js";
import { DEFAULT_CONFIG } from "../config/config-defaults.js";
import type { TulisConfig } from "../config/config-types.js";
import type { VariantGroup } from "../config/variants-types.js";
import { findGit } from "../git/find-git.js";
import { createGitRunner, type GitRunner } from "../git/git-runner.js";
import { buildIndex, type BuiltIndex } from "../indexer/build-index.js";
import { checkPage, type PageCheck } from "./check-page.js";
import type { TemplateRewrite } from "./check-model.js";
import { loadProdCopy } from "./prod-copy.js";
import type { ChangedLines, ProdCopy } from "./scope-model.js";

// Each helper repo is indexed through a worker thread; give setup room.
const T = 60_000;

const CONFIG: TulisConfig = {
  ...DEFAULT_CONFIG,
  include: ["docs/**/*.md"],
  docTypes: { frontmatterKey: "type", rules: [] },
};
const GROUPS: VariantGroup[] = [
  {
    id: "log-in",
    kind: "verb-noun",
    noun: "login",
    verb: "log in",
    source: "team",
  },
];

const COMMON = "To begin, log in to the SAP portal.";
const OUTPUT = "The output is similar to:";

/** 0 gives "a", 26 gives "ba": letters only, so every doc differs. */
function letters(index: number): string {
  let rest = index;
  let word = "";
  do {
    word = String.fromCharCode(97 + (rest % 26)) + word;
    rest = Math.floor(rest / 26);
  } while (rest > 0);
  return word;
}

/** Docs that hold `sentence`, plus docs that teach "SAP" as a product name. */
function repoFiles(sentence: string, count: number): Record<string, string> {
  const files: Record<string, string> = {};
  for (let i = 0; i < count; i += 1) {
    files[`docs/guides/g${letters(i)}.md`] =
      `# Guide\n\n${sentence}\n\n${OUTPUT}\n\n` +
      `Then read about the ${letters(i)} feature in detail.\n`;
  }
  for (let i = 0; i < 3; i += 1) {
    files[`docs/notes/n${letters(i)}.md`] =
      `# Note\n\nSAP version ${letters(i)} is out.\n`;
  }
  return files;
}

interface Helper {
  readonly index: BuiltIndex;
  readonly runner: GitRunner;
  readonly cache: OpenCache;
  readonly repo: TestRepo;
}

async function helper(files: Record<string, string>): Promise<Helper> {
  const repo = await createTestRepo();
  await repo.commit({ message: "docs", files });
  const runner = createGitRunner(await findGit(), repo.dir);
  const index = await buildIndex({
    runner,
    config: CONFIG,
    groups: GROUPS,
    workers: 1,
  });
  const cache = await openCache(
    await findCacheLocation(runner),
    createCacheKey(GROUPS),
  );
  return { index, runner, cache, repo };
}

function check(
  h: Helper,
  text: string,
  options: {
    path?: string;
    prodCopy?: ProdCopy;
    changedLines?: ChangedLines;
    config?: TulisConfig;
  } = {},
): PageCheck {
  return checkPage({
    index: h.index,
    config: options.config ?? CONFIG,
    groups: GROUPS,
    path: options.path ?? "docs/guides/new.md",
    text,
    syntax: "markdown",
    ...(options.prodCopy === undefined ? {} : { prodCopy: options.prodCopy }),
    ...(options.changedLines === undefined
      ? {}
      : { changedLines: options.changedLines }),
  });
}

function checked(result: PageCheck) {
  if (result.kind !== "checked") throw new Error("expected checked");
  return result;
}

function rewritesOf(result: PageCheck): readonly TemplateRewrite[] {
  return checked(result).rewrites;
}

const page = (sentence: string): string => `# Guide\n\n${sentence}\n`;

describe("rewrites from checkPage: the worked example", () => {
  let h: Helper;
  beforeAll(async () => {
    h = await helper(repoFiles(COMMON, 40));
  }, T);
  afterAll(() => {
    h.repo.cleanup();
  });

  it("rewrites the sentence and suggests the winner for the flag", () => {
    const result = check(h, page("login to the SAP portal to begin"));
    const [rewrite] = rewritesOf(result);
    expect(rewrite?.rewrite).toBe(COMMON);
    expect(rewrite?.text).toBe("login to the SAP portal to begin");
    expect(rewrite?.line).toBe(3);
    expect(rewrite?.range).toEqual({ start: 9, end: 41 });
    expect(rewrite?.match.docs).toBe(40);
    expect(rewrite?.match.reordered).toBe(true);
    const flag = checked(result).outcome.flags.find(
      (candidate) => candidate.observation.dimension === "term.log-in.verb",
    );
    expect(flag?.suggestion).toBe("log in");
  });

  it("gives no rewrite when a link or emphasis sits outside the slots", () => {
    const plain = "login to the SAP portal to begin";
    expect(rewritesOf(check(h, page(plain)))).toHaveLength(1);
    for (const marked of [
      "login to the SAP [portal](https://example.com/p) to begin",
      "login to the SAP **portal** to begin",
      "login to the SAP portal to begin &mdash; now",
    ]) {
      expect(rewritesOf(check(h, page(marked)))).toEqual([]);
    }
  });

  it("gives nothing for a sentence that is already common", () => {
    expect(rewritesOf(check(h, page(COMMON)))).toEqual([]);
  });

  it("gives nothing when the rewrite would be the same text", () => {
    // Only spacing differs from the common sentence: the template is exact.
    expect(
      rewritesOf(check(h, page("To begin,   log in to the SAP portal."))),
    ).toEqual([]);
  });

  it("keeps the writer's own word for a group slot without a flag", () => {
    const [rewrite] = rewritesOf(
      check(h, page("logs in to the SAP portal to begin")),
    );
    expect(rewrite?.rewrite).toBe("To begin, logs in to the SAP portal.");
  });

  it("lists rewrites in page order", () => {
    const text = page(
      "login to the SAP portal to begin\n\nThen\n\nlogin to the SAP portal to begin",
    );
    const lines = rewritesOf(check(h, text)).map((r) => r.line);
    expect(lines).toEqual([...lines].sort((a, b) => a - b));
    expect(lines).toHaveLength(2);
  });

  it("templateMaxEditDistance 0 still reorders but adds no words", () => {
    const config: TulisConfig = {
      ...CONFIG,
      tuning: { ...CONFIG.tuning, templateMaxEditDistance: 0 },
    };
    const text = page("login to the SAP portal to begin");
    expect(rewritesOf(check(h, text, { config }))).toHaveLength(1);
    const added = page("Output is similar to:");
    expect(rewritesOf(check(h, added))).toHaveLength(1);
    expect(rewritesOf(check(h, added, { config }))).toEqual([]);
  });

  it("limits rewrites to the changed lines like the flags", () => {
    const text = page("login to the SAP portal to begin");
    const lines = (set: number[]): ChangedLines => ({
      kind: "changed",
      base: "abc",
      lines: new Set(set),
    });
    expect(
      rewritesOf(check(h, text, { changedLines: lines([3]) })),
    ).toHaveLength(1);
    expect(rewritesOf(check(h, text, { changedLines: lines([1]) }))).toEqual(
      [],
    );
    expect(rewritesOf(check(h, text, { changedLines: lines([]) }))).toEqual([]);
    const whole: ChangedLines = { kind: "whole-file", reason: "no-head" };
    expect(rewritesOf(check(h, text, { changedLines: whole }))).toHaveLength(1);
    const added: ChangedLines = { kind: "new-file", base: "abc" };
    expect(rewritesOf(check(h, text, { changedLines: added }))).toHaveLength(1);
  });

  it("keeps a rewrite when only a later line of the sentence changed", () => {
    const text = page("login to the SAP portal\nto begin");
    const changed: ChangedLines = {
      kind: "changed",
      base: "abc",
      lines: new Set([4]),
    };
    expect(rewritesOf(check(h, text, { changedLines: changed }))).toHaveLength(
      1,
    );
  });

  it("keeps the flag suggestion after limiting to changed lines", () => {
    const text = page("login to the SAP portal to begin");
    const changed: ChangedLines = {
      kind: "changed",
      base: "abc",
      lines: new Set([3]),
    };
    const flags = checked(check(h, text, { changedLines: changed })).outcome
      .flags;
    expect(flags.map((flag) => flag.suggestion)).toContain("log in");
  });

  it("respects an ignore comment that names template.rewrite", () => {
    const sentence = "login to the SAP portal to begin";
    const withComment = (check: string): string =>
      `# Guide\n\n<!-- tulis-ignore ${check} -->\n${sentence}\n`;
    expect(rewritesOf(check(h, withComment("heading.case")))).toHaveLength(1);
    const result = check(h, withComment("template.rewrite"));
    expect(rewritesOf(result)).toEqual([]);
    // The word-choice flag is another check: it stays.
    expect(
      checked(result).outcome.flags.some(
        (flag) => flag.observation.dimension === "term.log-in.verb",
      ),
    ).toBe(true);
  });

  it("takes the capital off a group word that no longer starts the sentence", () => {
    const [rewrite] = rewritesOf(
      check(h, page("Login to the SAP portal to begin")),
    );
    expect(rewrite?.rewrite).toBe(COMMON);
  });
});

describe("self-comparison and new pages", () => {
  let h: Helper;
  beforeAll(async () => {
    h = await helper(repoFiles(COMMON, 5));
  }, T);
  afterAll(() => {
    h.repo.cleanup();
  });

  const EDITED = "login to the SAP portal to begin";

  it("counts a new page's docs in full", () => {
    expect(rewritesOf(check(h, page(EDITED)))).toHaveLength(1);
  });

  it("does not count the page's own prod copy toward minDocs", async () => {
    const path = "docs/guides/ga.md";
    const result = await loadProdCopy({
      index: h.index,
      cache: h.cache,
      runner: h.runner,
      config: CONFIG,
      groups: GROUPS,
      path,
    });
    if (result.kind !== "found") throw new Error("no prod copy");
    expect(result.copy.templates).toContain(
      "To begin, {LOG_IN} to the {PRODUCT} portal.",
    );
    // Five docs hold the pattern, one of them is this page: four are left.
    const text = `# Guide\n\n${EDITED}\n`;
    expect(rewritesOf(check(h, text, { path }))).toHaveLength(1);
    expect(rewritesOf(check(h, text, { path, prodCopy: result.copy }))).toEqual(
      [],
    );
  });
});

describe("templates with two UI labels, and capitals", () => {
  let h: Helper;
  beforeAll(async () => {
    const files = repoFiles("Log in to the SAP portal to begin.", 8);
    for (let i = 0; i < 8; i += 1) {
      files[`docs/ui/u${letters(i)}.md`] =
        `# Steps\n\nSelect **Save** and then **Cancel** to continue.\n\nRead ${letters(i)} next.\n`;
    }
    h = await helper(files);
  }, T);
  afterAll(() => {
    h.repo.cleanup();
  });

  it("refuses to reorder around a repeated placeholder", () => {
    expect(h.index.templates.repo.size).toBeGreaterThan(1);
    const text = page("To continue, select **Save** and then **Cancel**.");
    expect(rewritesOf(check(h, text))).toEqual([]);
  });

  it("pairs repeated placeholders by order when nothing is reordered", () => {
    const config: TulisConfig = {
      ...CONFIG,
      tuning: { ...CONFIG.tuning, templateMaxEditDistance: 2 },
    };
    const text = page("Select **First** and then **Second**.");
    expect(rewritesOf(check(h, text))).toEqual([]);
    const [rewrite] = rewritesOf(check(h, text, { config }));
    expect(rewrite?.rewrite).toBe(
      "Select **First** and then **Second** to continue.",
    );
  });

  it("puts a capital where the group word now starts the sentence", () => {
    const [rewrite] = rewritesOf(
      check(h, page("To begin, login to the SAP portal.")),
    );
    expect(rewrite?.rewrite).toBe("Log in to the SAP portal to begin.");
  });

  it("keeps product names as the writer typed them", () => {
    const [rewrite] = rewritesOf(
      check(h, page("To begin, login to the SAP portal.")),
    );
    expect(rewrite?.rewrite).toContain("SAP");
  });
});
