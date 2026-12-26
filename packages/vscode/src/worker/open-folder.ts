// What learning a folder and checking a page both need: opening the repo,
// and saying why when that fails. Runs in the worker.
import { stat } from "node:fs/promises";
import { join } from "node:path";
import {
  GitSetupError,
  NoProdRefError,
  TeamFileUseError,
  createGitRunner,
  findGit,
  findRepoRoot,
  listBranches,
  loadTeamSetup,
  unmatchedDisabledMessage,
  unusedPreferenceMessage,
  type GitRunner,
  type PageCheckRepo,
  type TeamVariants,
  type VariantGroup,
} from "@tulis/pena";
import { isBranch, isLine, isTeamFileName } from "./message-parts.js";
import {
  isErrorName,
  type FolderProblem,
  type IndexOutcome,
  type WorkerSetup,
} from "./messages.js";

/** A repo with its team files loaded. */
export interface OpenedRepo {
  readonly repo: PageCheckRepo;
  /** The shipped word groups. */
  readonly seeds: readonly VariantGroup[];
  /** The team's own word groups file. */
  readonly team: TeamVariants;
  /** Warnings about the team files, worded for a writer. Not yet safe to show. */
  readonly notes: readonly string[];
}

export type Failed = Extract<IndexOutcome, { kind: "failed" }>;

/** The open folder was moved or deleted, or is not a folder. */
class FolderGoneError extends Error {}

export function failed(problem: FolderProblem, errorName?: string): Failed {
  return { kind: "failed", problem, errorName };
}

function classNameOf(error: unknown): string | undefined {
  try {
    const name: unknown =
      error instanceof Error ? error.constructor.name : undefined;
    return isErrorName(name) ? name : undefined;
  } catch {
    // An odd error without a class must still get an answer.
    return undefined;
  }
}

/** The repo each team file error came from, to say where the file is. */
const errorRoots = new WeakMap<TeamFileUseError, string>();

function teamFileFailure(error: TeamFileUseError): Failed {
  const { file } = error;
  if (!isTeamFileName(file)) {
    return failed("team-file");
  }
  const line = error.issues[0]?.line;
  const root = errorRoots.get(error);
  return {
    ...failed("team-file"),
    file,
    ...(root === undefined ? {} : { path: join(root, ...file.split("/")) }),
    ...(isLine(line) ? { line } : {}),
  };
}

/** Never carries the error's message, which can hold text from the repo. */
export function failureFor(error: unknown): Failed {
  if (error instanceof FolderGoneError) {
    return failed("folder-gone");
  }
  if (error instanceof GitSetupError) {
    return failed("no-git");
  }
  if (error instanceof NoProdRefError) {
    const { branch } = error;
    return {
      ...failed("no-prod-branch"),
      ...(isBranch(branch) ? { branch } : {}),
    };
  }
  if (error instanceof TeamFileUseError) {
    return teamFileFailure(error);
  }
  return failed("other", classNameOf(error));
}

function gitFor(setup: WorkerSetup): ReturnType<typeof findGit> {
  return findGit(setup.gitPath === undefined ? {} : { gitPath: setup.gitPath });
}

/**
 * Like failureFor, but also tells a repo with no branches at all apart from
 * one that only lacks the main branch.
 */
export async function failureIn(
  setup: WorkerSetup,
  folder: string,
  error: unknown,
): Promise<Failed> {
  // Git fails in all sorts of ways in a folder that has gone.
  try {
    await checkFolderExists(folder);
  } catch (missing) {
    if (missing instanceof FolderGoneError) {
      return failed("folder-gone");
    }
  }
  if (error instanceof NoProdRefError) {
    try {
      const git = await gitFor(setup);
      const branches = await listBranches(createGitRunner(git, folder));
      if (branches.length === 0) {
        return failed("no-branches");
      }
    } catch {
      // The look failed, so only what is already known is said.
    }
  }
  return failureFor(error);
}

async function checkFolderExists(folder: string): Promise<void> {
  let found: Awaited<ReturnType<typeof stat>>;
  try {
    found = await stat(folder);
  } catch (error) {
    const code =
      error instanceof Error && "code" in error ? error.code : undefined;
    if (code === "ENOENT" || code === "ENOTDIR") {
      throw new FolderGoneError();
    }
    throw error;
  }
  if (!found.isDirectory()) {
    throw new FolderGoneError();
  }
}

/**
 * The repo that holds `folder`, with no team file read; undefined when there
 * is none.
 */
export async function findRepo(
  setup: WorkerSetup,
  folder: string,
): Promise<{ readonly root: string; readonly runner: GitRunner } | undefined> {
  await checkFolderExists(folder);
  const git = await gitFor(setup);
  const found = await findRepoRoot(createGitRunner(git, folder));
  if (found.kind === "not-a-repo") {
    return undefined;
  }
  const { root } = found;
  return { root, runner: createGitRunner(git, root) };
}

/**
 * Opens the repo that holds `folder`; undefined when there is none. Rejects
 * for any other problem, which failureFor names.
 */
export async function openFolder(
  setup: WorkerSetup,
  folder: string,
): Promise<OpenedRepo | undefined> {
  const found = await findRepo(setup, folder);
  if (found === undefined) {
    return undefined;
  }
  const { root, runner } = found;
  let setupFiles: Awaited<ReturnType<typeof loadTeamSetup>>;
  try {
    setupFiles = await loadTeamSetup(root);
  } catch (error) {
    if (error instanceof TeamFileUseError) {
      errorRoots.set(error, root);
    }
    throw error;
  }
  const { config, groups, seeds, team } = setupFiles;
  const notes = [
    ...setupFiles.warnings,
    ...setupFiles.unmatchedDisabled.map((id) => unmatchedDisabledMessage(id)),
    ...setupFiles.unusedPreferences.map((id) => unusedPreferenceMessage(id)),
  ];
  return {
    repo: { root, runner, config, groups },
    seeds,
    team,
    notes,
  };
}
