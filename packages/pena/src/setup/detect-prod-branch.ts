import { isNotFoundExit, type GitRunner } from "../git/git-runner.js";
import {
  NoProdRefError,
  PROD_REMOTE,
  resolveProdRef,
  type ProdRef,
} from "../git/prod-ref.js";
import { isValidBranchName } from "../git/ref-name.js";
import { UnclearProdBranchError } from "./setup-model.js";

const REMOTE_PREFIX = `refs/remotes/${PROD_REMOTE}/`;
const LOCAL_PREFIX = "refs/heads/";
const REMOTE_HEAD = `${REMOTE_PREFIX}HEAD`;

/** The branch `origin/HEAD` points at, or undefined when it is missing or dangling. */
async function originHeadBranch(
  runner: GitRunner,
): Promise<string | undefined> {
  let output: string;
  try {
    output = await runner.run("rev-parse", [
      "-q",
      "--verify",
      "--symbolic-full-name",
      REMOTE_HEAD,
    ]);
  } catch (error) {
    if (isNotFoundExit(error)) {
      return undefined;
    }
    throw error;
  }
  const ref = output.split(/\r?\n/)[0] ?? "";
  return ref.startsWith(REMOTE_PREFIX)
    ? ref.slice(REMOTE_PREFIX.length)
    : undefined;
}

/** The branch name when the repo and origin hold exactly one between them. */
async function onlyBranch(runner: GitRunner): Promise<string | undefined> {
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
      if (ref.startsWith(prefix)) {
        names.add(ref.slice(prefix.length));
      }
    }
  }
  const [first] = names;
  return names.size === 1 ? first : undefined;
}

/** undefined when `branch` can't be used, so the next rule is tried. */
async function tryBranch(
  runner: GitRunner,
  branch: string | undefined,
): Promise<ProdRef | undefined> {
  if (branch === undefined || !isValidBranchName(branch)) {
    return undefined;
  }
  try {
    return await resolveProdRef(runner, branch);
  } catch (error) {
    if (error instanceof NoProdRefError) {
      return undefined;
    }
    throw error;
  }
}

/**
 * The prod branch: what `origin/HEAD` points at, then `main`, then `master`,
 * then the only branch. Throws UnclearProdBranchError when none works.
 */
export async function detectProdBranch(runner: GitRunner): Promise<ProdRef> {
  const found =
    (await tryBranch(runner, await originHeadBranch(runner))) ??
    (await tryBranch(runner, "main")) ??
    (await tryBranch(runner, "master")) ??
    (await tryBranch(runner, await onlyBranch(runner)));
  if (found === undefined) {
    throw new UnclearProdBranchError();
  }
  return found;
}
