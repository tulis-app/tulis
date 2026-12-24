import { lstat, stat } from "node:fs/promises";
import { join, resolve } from "node:path";
import { isInside, resolveRealRoot } from "../paths/safe-path.js";
import { GitCommandError, type GitRunner } from "./git-runner.js";

/** git's exit code for "not a git repository". */
const NOT_A_REPO_EXIT_CODE = 128;

export type RepoRootResult =
  | { readonly kind: "found"; readonly root: string }
  | {
      readonly kind: "not-a-repo";
      /** git's first error line, already safe; undefined when it said nothing. */
      readonly gitMessage: string | undefined;
    };

function firstLine(text: string): string | undefined {
  const line = text.split(/\r?\n/, 1)[0] ?? "";
  return line === "" ? undefined : line;
}

/** Drops the one line break git ends its answer with; a path may end in spaces. */
function stripLineBreak(text: string): string {
  if (text.endsWith("\r\n")) {
    return text.slice(0, -2);
  }
  return text.endsWith("\n") ? text.slice(0, -1) : text;
}

/** True when `<root>/.git` is a folder or a file, directly or through a link. */
async function hasGitEntry(root: string): Promise<boolean> {
  const path = join(root, ".git");
  try {
    let entry = await lstat(path);
    if (entry.isSymbolicLink()) {
      entry = await stat(path);
    }
    return entry.isDirectory() || entry.isFile();
  } catch {
    return false;
  }
}

/** True when `folder` is `root` or below it, comparing real paths, so links and other spellings of a folder still match. */
async function isAtOrInside(root: string, folder: string): Promise<boolean> {
  const realRoot = await resolveRealRoot(root);
  const realFolder = await resolveRealRoot(folder);
  return realFolder === realRoot || isInside(realRoot, realFolder);
}

/**
 * The working tree root of the repo that holds `runner.repoDir`. A root
 * without a `.git` entry is refused: a folder inside a clone can be laid out
 * as a repo of its own, with its own settings, and git before 2.38 uses it.
 * Those settings can also name another repo as the root, so a root that does
 * not hold `runner.repoDir` is refused too. Rejects with GitCommandError for
 * any other git failure, and with SafePathError when a folder can't be opened.
 */
export async function findRepoRoot(runner: GitRunner): Promise<RepoRootResult> {
  let output: string;
  try {
    output = await runner.run("rev-parse", ["--show-toplevel"]);
  } catch (error) {
    if (
      error instanceof GitCommandError &&
      error.exitCode === NOT_A_REPO_EXIT_CODE
    ) {
      return { kind: "not-a-repo", gitMessage: firstLine(error.stderr) };
    }
    throw error;
  }
  const root = resolve(stripLineBreak(output));
  if (
    !(await hasGitEntry(root)) ||
    !(await isAtOrInside(root, runner.repoDir))
  ) {
    return { kind: "not-a-repo", gitMessage: undefined };
  }
  return { kind: "found", root };
}
