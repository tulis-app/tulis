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
import { countDocs, type CountedDoc } from "../indexer/aggregate.js";
import { buildIndex, type BuiltIndex } from "../indexer/build-index.js";
import type { CheckFlag, UndecidedCheck } from "./check-model.js";
import { checkPage, type PageCheck } from "./check-page.js";
import { loadProdCopy } from "./prod-copy.js";
import type { ProdCopy } from "./scope-model.js";

// The tests index a real repo through a worker thread; give each 60 seconds.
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

function page(title: string, signIn?: "log in" | "login"): string {
  const lines = [`# ${title}`, "", "## Next steps", ""];
  if (signIn !== undefined) lines.push(`You ${signIn} first.`, "");
  return lines.join("\n");
}

const SENTENCE = [
  "Install the agent",
  "Upgrade the agent",
  "Remove the agent",
  "Configure the agent",
  "Monitor the agent",
];
const TITLE = [
  "Command Line Tools",
  "Config File Format",
  "Error Code List",
  "Rate Limit Table",
  "Plugin Hook Names",
];

const FILES: Record<string, string> = {};
// guides: exactly minDocs docs, all sentence case.
SENTENCE.forEach((title, n) => {
  FILES[`guides/g${String(n)}.md`] = page(title);
});
// reference: minDocs docs, all title case, so the repo alone has no winner.
TITLE.forEach((title, n) => {
  FILES[`reference/r${String(n)}.md`] = page(title);
});
// A doc type of one doc.
FILES["solo/only.md"] = page("Only one here");
// Root docs have no doc type. Five say "log in", the last says "login".
for (let n = 0; n < 5; n += 1) {
  FILES[`n${String(n)}.md`] = page("Some notes here", "log in");
}
FILES["n5.md"] = page("Some notes here", "login");
FILES["mine.md"] = page("Some notes here", "login");

let repo: TestRepo;
let runner: GitRunner;
let cache: OpenCache;
let index: BuiltIndex;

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
}, T);

afterAll(() => {
  repo.cleanup();
});

async function copyOf(path: string): Promise<ProdCopy> {
  const result = await loadProdCopy({
    index,
    cache,
    runner,
    config: CONFIG,
    groups: GROUPS,
    path,
  });
  if (result.kind !== "found") throw new Error("no prod copy: " + result.kind);
  return result.copy;
}

function check(path: string, text: string, prodCopy?: ProdCopy): PageCheck {
  return checkPage({
    index,
    config: CONFIG,
    groups: GROUPS,
    path,
    text,
    syntax: "markdown",
    ...(prodCopy === undefined ? {} : { prodCopy }),
  });
}

function outcomeOf(result: PageCheck) {
  if (result.kind !== "checked") throw new Error("expected checked");
  return result.outcome;
}

function flagFor(result: PageCheck, dimension: string): CheckFlag | undefined {
  return outcomeOf(result).flags.find(
    (flag) => flag.observation.dimension === dimension,
  );
}

function undecidedFor(
  result: PageCheck,
  dimension: string,
): UndecidedCheck | undefined {
  const outcome = outcomeOf(result);
  return [...outcome.noClearConvention, ...outcome.tooFewDocs].find(
    (entry) => entry.verdict.dimension === dimension,
  );
}

describe("checkPage with the page's prod copy", () => {
  it("indexes the fixture as designed", () => {
    expect(index.docs).toHaveLength(18);
    expect(index.counts.docTypes.get("guides")?.docs).toBe(5);
    expect(index.counts.docTypes.get("solo")?.docs).toBe(1);
    expect(index.counts.untypedDocs).toBe(7);
  });

  it(
    "drops a doc type below minDocs: the flag goes and the repo decides",
    { timeout: T },
    async () => {
      const text = page("Command Line Tools");
      const alone = check("guides/g0.md", text);
      const flag = flagFor(alone, "heading.case.h1");
      expect(flag?.winner).toBe("sentence");
      expect(flag?.verdict.scope).toEqual({
        kind: "doc-type",
        docType: "guides",
      });

      const self = check("guides/g0.md", text, await copyOf("guides/g0.md"));
      expect(flagFor(self, "heading.case.h1")).toBeUndefined();
      const undecided = undecidedFor(self, "heading.case.h1");
      expect(undecided?.verdict.scope).toEqual({
        kind: "repo",
        reason: "too-few-docs-in-doc-type",
      });
      expect(undecided?.verdict.decision.status).toBe("no-clear-convention");
    },
  );

  it(
    "makes a doc type of one doc disappear: doc-type-not-in-prod",
    { timeout: T },
    async () => {
      const text = page("Only One Here");
      const alone = check("solo/only.md", text);
      expect(undecidedFor(alone, "heading.case.h1")?.verdict.scope).toEqual({
        kind: "repo",
        reason: "too-few-docs-in-doc-type",
      });
      const self = check("solo/only.md", text, await copyOf("solo/only.md"));
      expect(undecidedFor(self, "heading.case.h1")?.verdict.scope).toEqual({
        kind: "repo",
        reason: "doc-type-not-in-prod",
      });
    },
  );

  it(
    "turns a split into a flag when the page's own copy was the split",
    { timeout: T },
    async () => {
      const text = page("Some notes here", "login");
      const alone = check("mine.md", text);
      expect(flagFor(alone, "term.sign-in")).toBeUndefined();
      expect(undecidedFor(alone, "term.sign-in")?.verdict.decision.status).toBe(
        "no-clear-convention",
      );

      const self = check("mine.md", text, await copyOf("mine.md"));
      const flag = flagFor(self, "term.sign-in");
      expect(flag?.winner).toBe("log in");
      expect(flag?.observation.value).toBe("login");
      expect(flag?.verdict.scope).toEqual({
        kind: "repo",
        reason: "no-doc-type",
      });
    },
  );

  it("does not change the index counts", { timeout: T }, async () => {
    const before = structuredClone(index.counts);
    check("guides/g0.md", page("Install it"), await copyOf("guides/g0.md"));
    expect(index.counts).toEqual(before);
  });

  it("removes the page's own weight, not a whole use", () => {
    const untyped = { from: "none" } as const;
    const uses = (value: string, weight: number): CountedDoc => ({
      docType: untyped,
      counts: new Map([["term.sign-in", new Map([[value, 1]])]]),
      weight,
    });
    const others = [
      ...[1, 1, 0.5, 0.25, 0.25].map((weight) => uses("log in", weight)),
      uses("login", 1),
    ];
    const mine = uses("login", 0.5);
    const text = page("Some notes here", "login");
    const prodCopy: ProdCopy = {
      docType: mine.docType,
      counts: mine.counts,
      weight: mine.weight,
      templates: [],
    };

    const withPage = { ...index, counts: countDocs([...others, mine]) };
    const without = { ...index, counts: countDocs(others) };
    const run = (using: BuiltIndex, copy?: ProdCopy): PageCheck =>
      checkPage({
        index: using,
        config: CONFIG,
        groups: GROUPS,
        path: "mine.md",
        text,
        syntax: "markdown",
        ...(copy === undefined ? {} : { prodCopy: copy }),
      });

    const expected = run(without);
    expect(run(withPage, prodCopy)).toEqual(expected);
    // Control: removing a whole use instead of half of one gives another result.
    expect(run(withPage, { ...prodCopy, weight: 1 })).not.toEqual(expected);
    expect(run(withPage)).not.toEqual(expected);
  });
});
