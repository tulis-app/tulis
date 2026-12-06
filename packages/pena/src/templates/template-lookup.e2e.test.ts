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
import {
  buildTemplateWordIndex,
  findTemplateCandidates,
} from "./template-index.js";
import type { TemplateWordIndex } from "./template-types.js";
import { templateWords } from "./template-words.js";

// Each test indexes a real repo through a worker thread; give it room on slow CI.
const T = 60_000;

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
// Shares a few words with the spec template ("begin", "the", "portal").
const RELATED = "Restart the portal service before you begin.";
// Shares no word with the spec template.
const UNRELATED = "Backups run nightly without any manual effort.";
const GUIDES = 8;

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

function files(): Record<string, string> {
  const result: Record<string, string> = {};
  for (let i = 0; i < GUIDES; i += 1) {
    result[`docs/guides/g${letters(i)}.md`] =
      `# Guide\n\n${SPEC_SENTENCE}\n\n${RELATED}\n\n` +
      `Then read about the ${letters(i)} feature in detail.\n`;
  }
  for (let i = 0; i < 4; i += 1) {
    result[`docs/concepts/c${letters(i)}.md`] =
      `# Concept\n\n${UNRELATED}\n\nThis idea number ${letters(i)} explains how the system works.\n`;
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

/** The page's sentences as word keys, through the same path as checkPage. */
function pageWords(text: string, index: BuiltIndex): string[][] {
  const analysis = analyseDoc(text, "markdown", {
    registry: createExtractorRegistry(
      createBuiltInExtractors({ groups: GROUPS }),
    ),
    templateTerms: createTemplateTerms(GROUPS),
  });
  if (analysis.kind === "skipped") return [];
  return analysis.templates.map((template) =>
    templateWords(settleTemplate(template, index.properNounForms)),
  );
}

function lookup(
  wordIndex: TemplateWordIndex,
  built: BuiltIndex,
  sentence: string,
  maxEdits: number,
): string[] {
  const sentences = pageWords(sentence + "\n", built);
  expect(sentences).toHaveLength(1);
  const words = sentences[0] ?? [];
  const found = findTemplateCandidates(wordIndex, words, maxEdits);
  for (const candidate of found) {
    expect(built.templates.repo.get(candidate.hash)?.text).toBe(candidate.text);
  }
  return found.map((candidate) => candidate.text);
}

describe("template lookup after a real index build", () => {
  it(
    "finds the right candidates for sample page sentences",
    { timeout: T },
    async () => {
      const repo = await createTestRepo();
      repos.push(repo);
      await repo.commit({ message: "docs", files: files() });
      const built = await savedIndex(createGitRunner(git, repo.dir));

      // Only the three shared sentences were counted.
      expect(
        [...built.templates.repo.values()].map((t) => t.text).sort(),
      ).toEqual([RELATED, SPEC, UNRELATED].sort());
      const wordIndex = buildTemplateWordIndex(built.templates.repo);

      // Exact match after settling: all words shared, at no edits.
      const exact = findTemplateCandidates(
        wordIndex,
        pageWords("To begin, sign in to the SAP portal.\n", built)[0] ?? [],
        0,
      );
      expect(exact.map((c) => c.text)).toEqual([SPEC]);
      expect(exact[0]?.hash).toBe(templateHash(SPEC));
      expect(exact[0]?.sharedWords).toBe(exact[0]?.words.length);

      // One word changed: found with one edit, not with none.
      const changed = "To start, log in to the SAP portal.";
      expect(lookup(wordIndex, built, changed, 0)).toEqual([]);
      expect(lookup(wordIndex, built, changed, 1)).toEqual([SPEC]);

      // Same words in another order and case still match with no edits.
      expect(
        lookup(wordIndex, built, "log in to the SAP portal to begin", 0),
      ).toEqual([SPEC]);

      // Nothing close: no shared word with any counted template.
      expect(
        lookup(wordIndex, built, "Zebras graze quietly nearby.", 20),
      ).toEqual([]);
    },
  );

  it(
    "never offers a sentence that was used in one doc only",
    { timeout: T },
    async () => {
      const repo = await createTestRepo();
      repos.push(repo);
      await repo.commit({ message: "docs", files: files() });
      const built = await savedIndex(createGitRunner(git, repo.dir));
      const wordIndex = buildTemplateWordIndex(built.templates.repo);
      const oneOff = "Then read about the a feature in detail.";

      const found = lookup(wordIndex, built, oneOff, 20);
      expect(found).not.toContain(oneOff);
      for (const text of found) {
        expect([...built.templates.repo.values()].map((t) => t.text)).toContain(
          text,
        );
      }
    },
  );

  it(
    "gives candidates whose hash and text come from the saved counts",
    { timeout: T },
    async () => {
      const repo = await createTestRepo();
      repos.push(repo);
      await repo.commit({ message: "docs", files: files() });
      const built = await savedIndex(createGitRunner(git, repo.dir));
      const wordIndex = buildTemplateWordIndex(built.templates.repo);
      const words = pageWords(`${SPEC_SENTENCE}\n`, built)[0] ?? [];

      const found = findTemplateCandidates(wordIndex, words, 20);
      expect(found.length).toBeGreaterThan(0);
      expect(found[0]?.text).toBe(SPEC);
      for (const candidate of found) {
        const counted = built.templates.repo.get(candidate.hash);
        expect(counted).toBeDefined();
        expect(candidate.text).toBe(counted?.text);
      }
    },
  );
});
