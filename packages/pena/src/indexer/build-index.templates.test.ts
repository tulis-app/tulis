import { createTestRepo, type TestRepo } from "@tulis/testkit";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { DEFAULT_CONFIG } from "../config/config-defaults.js";
import type { TulisConfig } from "../config/config-types.js";
import type { VariantGroup } from "../config/variants-types.js";
import { findGit, type GitExecutable } from "../git/find-git.js";
import { createGitRunner, type GitRunner } from "../git/git-runner.js";
import { templateHash } from "../templates/count-templates.js";
import { buildIndex, type BuildIndexOptions } from "./build-index.js";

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

const TEXT = "To begin, {SIGN_IN} to the {PRODUCT} portal.";
const SENTENCE = "To begin, log in to the SAP portal.";
const GUIDES = 40;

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

function guide(index: number): string {
  return (
    "# Guide\n\n" +
    SENTENCE +
    "\n\n" +
    `Then read about the ${letters(index)} feature in detail.\n`
  );
}

function files(): Record<string, string> {
  const result: Record<string, string> = {};
  for (let i = 0; i < GUIDES; i += 1) {
    result[`docs/guides/g${letters(i)}.md`] = guide(i);
  }
  for (let i = 0; i < 3; i += 1) {
    result[`docs/concepts/c${letters(i)}.md`] =
      `# Concept\n\nThis idea number ${letters(i)} explains how the system works.\n`;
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

function options(runner: GitRunner): BuildIndexOptions {
  return { runner, config: CONFIG, groups: GROUPS, workers: 1 };
}

describe("template counts in the built index", () => {
  it(
    "counts the shared sentence per scope, reuses it, and updates on a change",
    { timeout: T },
    async () => {
      const repo = await createTestRepo();
      repos.push(repo);
      await repo.commit({ message: "docs", files: files() });
      const runner = createGitRunner(git, repo.dir);
      const hash = templateHash(TEXT);
      const expected = { text: TEXT, uses: GUIDES, docs: GUIDES };

      const built = await buildIndex(options(runner));
      expect(built.templates.repo.get(hash)).toEqual(expected);
      expect(built.templates.docTypes.get("guides")?.get(hash)).toEqual(
        expected,
      );
      expect(built.templates.docTypes.get("concepts")?.has(hash)).not.toBe(
        true,
      );
      // Every other sentence is used in one doc only, so it is not kept.
      expect(built.templates.repo.size).toBe(1);

      const second = await buildIndex(options(runner));
      expect(second.freshness).toBe("unchanged");
      expect(second.templates).toEqual(built.templates);

      await repo.commit({
        message: "drop the sentence from one guide",
        files: {
          "docs/guides/ga.md": "# Guide\n\nOnly this remains here today.\n",
        },
      });
      const refreshed = await buildIndex(options(runner));
      expect(refreshed.stats.analysed).toBe(1);
      const fewer = { text: TEXT, uses: GUIDES - 1, docs: GUIDES - 1 };
      expect(refreshed.templates.repo.get(hash)).toEqual(fewer);
      expect(refreshed.templates.docTypes.get("guides")?.get(hash)).toEqual(
        fewer,
      );
    },
  );
});
