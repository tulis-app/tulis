import { createTestRepo, type TestRepo } from "@tulis/testkit";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { DEFAULT_CONFIG } from "../config/config-defaults.js";
import type { TulisConfig } from "../config/config-types.js";
import type { VariantGroup } from "../config/variants-types.js";
import { createBuiltInExtractors } from "../extract/built-in-extractors.js";
import { createExtractorRegistry } from "../extract/registry.js";
import { findGit, type GitExecutable } from "../git/find-git.js";
import { createGitRunner, type GitRunner } from "../git/git-runner.js";
import { analyseDoc } from "../indexer/analyse-doc.js";
import { buildIndex, type BuiltIndex } from "../indexer/build-index.js";
import { createTemplateTerms } from "./build-templates.js";
import { settleTemplate, templateHash } from "./count-templates.js";
import { countOwnTemplates, findNearMatch } from "./near-match.js";
import { buildTemplateWordIndex } from "./template-index.js";
import type { NearMatchResult } from "./template-types.js";

// Each test indexes a real repo through a worker thread; give it room on slow CI.
const T = 60_000;
const MIN_DOCS = 5;

const CONFIG: TulisConfig = {
  ...DEFAULT_CONFIG,
  include: ["docs/**/*.md"],
  docTypes: { frontmatterKey: "type", rules: [] },
};

const GROUPS: VariantGroup[] = [
  {
    id: "sign-in",
    kind: "synonym",
    variants: ["sign in", "log in"],
    source: "team",
  },
];

const SPEC = "To begin, {SIGN_IN} to the {PRODUCT} portal.";
const SPEC_SENTENCE = "To begin, log in to the SAP portal.";
const OUTPUT = "The output is similar to:";

/** 0 gives "a", 1 gives "b", 26 gives "ba": letters only, so every doc differs. */
function letters(index: number): string {
  let rest = index;
  let word = "";
  do {
    word = String.fromCharCode(97 + (rest % 26)) + word;
    rest = Math.floor(rest / 26);
  } while (rest > 0);
  return word;
}

/** `count` docs that all hold the spec sentence, each with one line of its own. */
function specDocs(count: number, withOutput: boolean): Record<string, string> {
  const result: Record<string, string> = {};
  for (let i = 0; i < count; i += 1) {
    const output = withOutput ? `${OUTPUT}\n\n` : "";
    result[`docs/guides/g${letters(i)}.md`] =
      `# Guide\n\n${SPEC_SENTENCE}\n\n${output}` +
      `Then read about the ${letters(i)} feature in detail.\n`;
  }
  return result;
}

let git: GitExecutable;
let repos: TestRepo[] = [];

beforeAll(async () => {
  git = await findGit();
});

afterEach(() => {
  for (const repo of repos) repo.cleanup();
  repos = [];
});

/** Builds twice and returns the second run, which read the saved index. */
async function savedIndex(runner: GitRunner): Promise<BuiltIndex> {
  const options = { runner, config: CONFIG, groups: GROUPS, workers: 1 };
  await buildIndex(options);
  const second = await buildIndex(options);
  expect(second.freshness).toBe("unchanged");
  return second;
}

async function indexFiles(files: Record<string, string>): Promise<BuiltIndex> {
  const repo = await createTestRepo();
  repos.push(repo);
  await repo.commit({ message: "docs", files });
  return savedIndex(createGitRunner(git, repo.dir));
}

/** A page's settled templates, through the same path as checkPage. */
function settledTemplates(text: string, built: BuiltIndex): string[] {
  const analysis = analyseDoc(text, "markdown", {
    registry: createExtractorRegistry(
      createBuiltInExtractors({ groups: GROUPS }),
    ),
    templateTerms: createTemplateTerms(GROUPS),
  });
  if (analysis.kind === "skipped") return [];
  return analysis.templates.map((template) =>
    settleTemplate(template, built.properNounForms),
  );
}

/** Runs the near-match decision for one page sentence. */
function decide(
  built: BuiltIndex,
  sentence: string,
  own: ReadonlyMap<string, number> = new Map(),
): NearMatchResult {
  const settled = settledTemplates(sentence + "\n", built);
  expect(settled).toHaveLength(1);
  return findNearMatch(
    buildTemplateWordIndex(built.templates.repo),
    built.templates.repo,
    settled[0] ?? "",
    own,
    {
      maxAddedWords: DEFAULT_CONFIG.tuning.templateMaxEditDistance,
      minDocs: MIN_DOCS,
    },
  );
}

describe("near-match decision after a real index build", () => {
  it(
    "decides each sample sentence from a real repo",
    { timeout: T },
    async () => {
      const built = await indexFiles(specDocs(6, true));
      const texts = [...built.templates.repo.values()].map((t) => t.text);
      expect(texts).toContain(SPEC);
      expect(texts).toContain(OUTPUT);

      // Already a common template: exact, no flag.
      const exact = decide(built, SPEC_SENTENCE);
      expect(exact).toEqual({
        kind: "exact",
        hash: templateHash(SPEC),
        uses: 6,
        docs: 6,
      });

      // The spec's worked example: same words, other order.
      const reordered = decide(built, "login to the SAP portal to begin");
      expect(reordered.kind).toBe("near");
      if (reordered.kind === "near") {
        expect(reordered.match.text).toBe(SPEC);
        expect(reordered.match.hash).toBe(templateHash(SPEC));
        expect(reordered.match.addedWords).toBe(0);
        expect(reordered.match.reordered).toBe(true);
        expect(reordered.match.wordEdits).toBe(4);
      }

      // One word added, in order.
      const added = decide(built, "Output is similar to:");
      expect(added.kind).toBe("near");
      if (added.kind === "near") {
        expect(added.match.text).toBe(OUTPUT);
        expect(added.match.addedWords).toBe(1);
        expect(added.match.reordered).toBe(false);
      }

      // A replaced word is not a near match.
      expect(decide(built, "To start, log in to the SAP portal.")).toEqual({
        kind: "none",
      });

      // Capitals and punctuation only: other checks own that.
      expect(decide(built, "to begin, log in to the SAP portal")).toEqual({
        kind: "none",
      });
    },
  );

  it(
    "leaves out the page's own copy when counting docs",
    { timeout: T },
    async () => {
      // SAP must be learned as a product name, so other docs mention it too.
      const files = specDocs(5, false);
      for (let i = 0; i < 3; i += 1) {
        files[`docs/notes/n${letters(i)}.md`] =
          `# Note\n\nSAP version ${letters(i)} is out.\n`;
      }
      const built = await indexFiles(files);
      expect(built.templates.repo.get(templateHash(SPEC))?.docs).toBe(5);

      const page = files["docs/guides/ga.md"] ?? "";
      const own = countOwnTemplates(settledTemplates(page, built));
      expect(own.get(templateHash(SPEC))).toBe(1);

      const sentence = "login to the SAP portal to begin";
      // Without the page's own copy only 4 docs are left: not common.
      expect(decide(built, sentence, own)).toEqual({ kind: "none" });
      // A new page has no own copy: all 5 docs count.
      const fresh = decide(built, sentence);
      expect(fresh.kind).toBe("near");
      if (fresh.kind === "near") {
        expect(fresh.match.docs).toBe(5);
        expect(fresh.match.uses).toBe(5);
      }
    },
  );
});
