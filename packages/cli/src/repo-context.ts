import { statSync } from "node:fs";
import { resolve } from "node:path";
import {
  createGitRunner,
  findGit,
  findRepoRoot,
  loadTeamSetup,
  type GitRunner,
  type RejectedGroup,
  type TeamVariants,
  type TulisConfig,
  type VariantGroup,
} from "@tulis/pena";
import type { CliIo } from "./cli-io.js";
import { MissingFolderError, NotGitRepoError } from "./error-message.js";
import {
  unmatchedDisabledMessage,
  unusedPreferenceMessage,
} from "./messages.js";

export interface RepoContext {
  /** The working tree root. */
  readonly root: string;
  /** Runs git in the working tree root. */
  readonly runner: GitRunner;
  readonly config: TulisConfig;
  readonly groups: readonly VariantGroup[];
  /** Word groups the team turned down, so they are not suggested again. */
  readonly rejected: readonly RejectedGroup[];
  /** The shipped word groups. */
  readonly seeds: readonly VariantGroup[];
  /** The team's own word groups file, as loaded. */
  readonly team: TeamVariants;
  /** Config and variants warnings, in the order to print them. */
  readonly notes: readonly string[];
}

/** `typed` is the folder as the user wrote it, so the error can name it. */
function checkFolder(cwd: string, typed?: string): string {
  if (cwd === "") {
    throw new MissingFolderError();
  }
  const folder = resolve(cwd);
  try {
    if (statSync(folder).isDirectory()) {
      return folder;
    }
  } catch {
    // Falls through to the error below.
  }
  throw new MissingFolderError(typed);
}

/** Finds git and the repo root, and loads nothing from the repo. */
export async function findRepo(
  io: CliIo,
  where: string = io.cwd,
  typed?: string,
): Promise<Pick<RepoContext, "root" | "runner">> {
  const folder = checkFolder(where, typed);
  const git = await findGit({ env: io.env });
  const found = await findRepoRoot(createGitRunner(git, folder, io.env));
  if (found.kind === "not-a-repo") {
    throw new NotGitRepoError(found.gitMessage);
  }
  const { root } = found;
  return { root, runner: createGitRunner(git, root, io.env) };
}

/** Finds git and the repo root, then loads config, variants and seeds. */
export async function openRepo(io: CliIo): Promise<RepoContext> {
  return openRepoAt(io, io.cwd);
}

/** Like openRepo, for a folder given on the command line (resolved against io.cwd). */
export async function openRepoIn(
  io: CliIo,
  folder: string,
): Promise<RepoContext> {
  if (io.cwd === "") {
    throw new MissingFolderError();
  }
  return openRepoAt(io, resolve(io.cwd, folder), folder);
}

async function openRepoAt(
  io: CliIo,
  where: string,
  typed?: string,
): Promise<RepoContext> {
  const { root, runner } = await findRepo(io, where, typed);

  const setup = await loadTeamSetup(root);

  return {
    root,
    runner,
    config: setup.config,
    groups: setup.groups,
    seeds: setup.seeds,
    team: setup.team,
    rejected: setup.team.rejected,
    notes: [
      ...setup.warnings,
      ...setup.unmatchedDisabled.map((id) => unmatchedDisabledMessage(id)),
      ...setup.unusedPreferences.map((id) => unusedPreferenceMessage(id)),
    ],
  };
}
