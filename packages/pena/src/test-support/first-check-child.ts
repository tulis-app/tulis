/**
 * Run by check-page-first-use.test.ts in a process of its own, where the
 * tagger's library has not been used yet. Checks a page with the time limit
 * given, then reads the same page again with no limit, and prints both.
 *
 * Arguments: the folder of a repo, then a limit in milliseconds or nothing.
 */
import { DEFAULT_CONFIG } from "../config/config-defaults.js";
import { createBuiltInExtractors } from "../extract/built-in-extractors.js";
import { createExtractorRegistry } from "../extract/registry.js";
import { findGit } from "../git/find-git.js";
import { createGitRunner } from "../git/git-runner.js";
import { analyseDoc } from "../indexer/analyse-doc.js";
import { buildIndex } from "../indexer/build-index.js";
import { createTemplateTerms } from "../templates/build-templates.js";
import { checkPage } from "../checker/check-page.js";

const PAGE = [
  "# Set up the agent",
  "",
  "This guide helps you install the agent. It doesn't take long.",
  "",
  "1. Open the **Settings** page.",
  "2. To sign in, click **Log in** and enter your key.",
  "3. Run the tool, then check the output.",
  "",
].join("\n");

const [repoDir = "", limit = ""] = process.argv.slice(2);
const index = await buildIndex({
  runner: createGitRunner(await findGit(), repoDir),
  config: DEFAULT_CONFIG,
  groups: [],
  workers: 1,
});

const started = performance.now();
const first = checkPage({
  index,
  config: DEFAULT_CONFIG,
  groups: [],
  path: "new.md",
  text: PAGE,
  syntax: "markdown",
  ...(limit === "" ? {} : { timeLimitMs: Number(limit) }),
});
const firstMs = performance.now() - started;

const later = analyseDoc(PAGE, "markdown", {
  registry: createExtractorRegistry(createBuiltInExtractors({ groups: [] })),
  templateTerms: createTemplateTerms([]),
});
process.stdout.write(
  JSON.stringify({ kind: first.kind, firstMs, later: JSON.stringify(later) }),
);
