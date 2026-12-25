// What learning a folder and checking a page both need: opening the repo,
// and saying why when that fails. Runs in the worker.
import {
  GitSetupError,
  NoProdRefError,
  TeamFileUseError,
  createGitRunner,
  findGit,
  findRepoRoot,
  loadTeamSetup,
  type PageCheckRepo,
  type TeamVariants,
  type VariantGroup,
} from "@tulis/pena";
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
}

export type Failed = Extract<IndexOutcome, { kind: "failed" }>;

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

/** Never carries the error's message, which can hold text from the repo. */
export function failureFor(error: unknown): Failed {
  if (error instanceof GitSetupError) {
    return failed("no-git");
  }
  if (error instanceof NoProdRefError) {
    return failed("no-prod-branch");
  }
  if (error instanceof TeamFileUseError) {
    return failed("team-file");
  }
  return failed("other", classNameOf(error));
}

/**
 * Opens the repo that holds `folder`; undefined when there is none. Rejects
 * for any other problem, which failureFor names.
 */
export async function openFolder(
  setup: WorkerSetup,
  folder: string,
): Promise<OpenedRepo | undefined> {
  const git = await findGit(
    setup.gitPath === undefined ? {} : { gitPath: setup.gitPath },
  );
  const found = await findRepoRoot(createGitRunner(git, folder));
  if (found.kind === "not-a-repo") {
    return undefined;
  }
  const { config, groups, seeds, team } = await loadTeamSetup(found.root);
  const runner = createGitRunner(git, found.root);
  return { repo: { root: found.root, runner, config, groups }, seeds, team };
}
