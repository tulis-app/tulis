import { statSync } from "node:fs";
import { resolve } from "node:path";
import {
  GitCommandError,
  TeamFileUseError,
  VARIANTS_FILE,
  createGitRunner,
  findGit,
  loadConfig,
  loadSeedGroups,
  loadVariants,
  resolveVariantGroups,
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

/** git's exit code for "not a git repository". */
const NOT_A_REPO_EXIT_CODE = 128;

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

async function findRoot(runner: GitRunner): Promise<string> {
  let output: string;
  try {
    output = await runner.run("rev-parse", ["--show-toplevel"]);
  } catch (error) {
    if (
      error instanceof GitCommandError &&
      error.exitCode === NOT_A_REPO_EXIT_CODE
    ) {
      throw new NotGitRepoError(firstLine(error.stderr));
    }
    throw error;
  }
  return resolve(stripLineBreak(output));
}

/** Finds git and the repo root, and loads nothing from the repo. */
export async function findRepo(
  io: CliIo,
  where: string = io.cwd,
  typed?: string,
): Promise<Pick<RepoContext, "root" | "runner">> {
  const folder = checkFolder(where, typed);
  const git = await findGit({ env: io.env });
  const root = await findRoot(createGitRunner(git, folder, io.env));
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

  const loadedConfig = await loadConfig(root);
  const loadedVariants = await loadVariants(root);
  const seeds = await loadSeedGroups();
  const resolved = resolveVariantGroups(seeds, loadedVariants.variants);
  if (
    resolved.preferenceErrors.length > 0 &&
    !loadedVariants.fromNewerVersion
  ) {
    throw new TeamFileUseError(VARIANTS_FILE, resolved.preferenceErrors);
  }

  return {
    root,
    runner,
    config: loadedConfig.config,
    groups: resolved.groups,
    seeds,
    team: loadedVariants.variants,
    rejected: loadedVariants.variants.rejected,
    notes: [
      ...loadedConfig.warnings,
      ...loadedVariants.warnings,
      ...resolved.unmatchedDisabled.map((id) => unmatchedDisabledMessage(id)),
      ...resolved.unusedPreferences.map((id) => unusedPreferenceMessage(id)),
    ],
  };
}
