import { DEFAULT_CONFIG } from "../config/config-defaults.js";
import type { GitRunner } from "../git/git-runner.js";
import { listDocs } from "../indexer/list-docs.js";
import { detectDocTypes } from "./detect-doc-types.js";
import { findDocsFolder, findLeftOutMostly } from "./detect-docs-folder.js";
import { detectProdBranch } from "./detect-prod-branch.js";
import type { DetectedSetup } from "./setup-model.js";

/**
 * Finds the prod branch, docs folder and doc types, all from the prod commit.
 * Throws UnclearProdBranchError when the prod branch can't be told.
 */
export async function detectSetup(runner: GitRunner): Promise<DetectedSetup> {
  const prodRef = await detectProdBranch(runner);
  const { docs } = await listDocs(runner, prodRef.commit, DEFAULT_CONFIG);
  const docsFolder = findDocsFolder(docs.map((doc) => doc.path));
  const isKept = (path: string): boolean =>
    docsFolder === undefined || path.startsWith(`${docsFolder}/`);
  const kept = docs.filter((doc) => isKept(doc.path));
  const leftOut = docs.map((doc) => doc.path).filter((path) => !isKept(path));
  return {
    prodRef,
    docsFolder,
    docCount: kept.length,
    leftOut: leftOut.length,
    leftOutMostly:
      docsFolder === undefined
        ? undefined
        : findLeftOutMostly(leftOut, docsFolder),
    docTypes: await detectDocTypes(runner, kept, docsFolder),
  };
}
