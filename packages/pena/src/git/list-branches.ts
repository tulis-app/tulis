import type { GitRunner } from "./git-runner.js";
import { PROD_REMOTE } from "./prod-ref.js";
import { isValidBranchName } from "./ref-name.js";

const REMOTE_PREFIX = `refs/remotes/${PROD_REMOTE}/`;
const LOCAL_PREFIX = "refs/heads/";
const REMOTE_HEAD = `${REMOTE_PREFIX}HEAD`;
const MAX_BRANCHES = 1_000;
const FIRST_NAMES = ["main", "master"];

/** "main", then "master", then the rest in plain code unit order. */
function compareNames(a: string, b: string): number {
  const rank = (name: string): number => {
    const found = FIRST_NAMES.indexOf(name);
    return found === -1 ? FIRST_NAMES.length : found;
  };
  return rank(a) - rank(b) || (a < b ? -1 : a > b ? 1 : 0);
}

/**
 * The names of the local branches and of origin's branches, each once. Only
 * names Tulis accepts, and at most 1,000.
 */
export async function listBranches(runner: GitRunner): Promise<string[]> {
  const output = await runner.run("rev-parse", [
    "--symbolic-full-name",
    "--branches",
    `--remotes=${PROD_REMOTE}`,
  ]);
  const names = new Set<string>();
  for (const ref of output.split(/\r?\n/)) {
    if (ref === REMOTE_HEAD) {
      continue;
    }
    for (const prefix of [LOCAL_PREFIX, REMOTE_PREFIX]) {
      const name = ref.slice(prefix.length);
      if (ref.startsWith(prefix) && isValidBranchName(name)) {
        names.add(name);
      }
    }
  }
  return [...names].sort(compareNames).slice(0, MAX_BRANCHES);
}
