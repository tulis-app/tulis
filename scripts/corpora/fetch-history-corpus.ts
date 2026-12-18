import { execFile } from "node:child_process";
import {
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join, relative } from "node:path";
import { buildGitArgs, buildGitEnv } from "./fetch-corpus.ts";
import type { HistoryCorpus } from "./history-corpus-list.ts";

/**
 * Runs one git command and resolves with its stdout. Like the runner in
 * fetch-corpus.ts, plus an optional AbortSignal that stops the git process.
 */
export type HistoryGitRunner = (
  args: readonly string[],
  cwd: string,
  timeoutMs: number,
  signal?: AbortSignal,
) => Promise<string>;

export type HistoryFetchOutcome = "fetched" | "up-to-date";

export interface HistoryGitRunnerOptions {
  /** URL schemes git may use. Default ["https"]. Tests pass ["file"]. */
  readonly allowedProtocols?: readonly string[];
}

export interface FetchHistoryOptions {
  readonly git: HistoryGitRunner;
  readonly log: (line: string) => void;
  /** Total bytes below a folder. Default: a walk that never follows links. */
  readonly sizeOf?: (dir: string) => number;
  /** How often the size is checked while a network step runs. Default 2000. */
  readonly pollMs?: number;
}

/** The marker file inside `.git` that says a folder holds a finished fetch. */
export const HISTORY_MARKER = "tulis-history-ready";

const LONG_TIMEOUT_MS = 60 * 60 * 1000;
const SHORT_TIMEOUT_MS = 60 * 1000;
const MAX_OUTPUT_BYTES = 16 * 1024 * 1024;
const DEFAULT_POLL_MS = 2000;
const BYTES_PER_MB = 1024 * 1024;
const NAME_PATTERN = /^[a-z0-9][a-z0-9-]*$/;

export function createHistoryGitRunner(
  options: HistoryGitRunnerOptions = {},
): HistoryGitRunner {
  const allowedProtocols = options.allowedProtocols ?? ["https"];
  return (args, cwd, timeoutMs, signal) => {
    const gitArgs = buildGitArgs(args, allowedProtocols);
    const subcommand = args[0] ?? "(none)";
    return new Promise<string>((resolve, reject) => {
      execFile(
        "git",
        gitArgs,
        {
          cwd,
          timeout: timeoutMs,
          env: buildGitEnv(process.env),
          maxBuffer: MAX_OUTPUT_BYTES,
          windowsHide: true,
          ...(signal === undefined ? {} : { signal }),
        },
        (error, stdout, stderr) => {
          if (error === null) {
            resolve(stdout);
            return;
          }
          const reason =
            error.killed === true
              ? `stopped or timed out after ${String(Math.round(timeoutMs / 1000))} seconds at most`
              : "failed";
          const detail = stderr.trim();
          reject(
            new Error(
              `git ${subcommand} ${reason} in ${cwd}${detail === "" ? "" : `: ${detail}`}`,
              { cause: error },
            ),
          );
        },
      );
    });
  };
}

/**
 * Total size in bytes of the files below `dir`. Uses lstat and never follows
 * a link: a symbolic link counts as nothing and is not entered.
 */
export function folderSizeBytes(dir: string): number {
  let total = 0;
  const pending = [dir];
  for (;;) {
    const current = pending.pop();
    if (current === undefined) {
      return total;
    }
    let names: string[];
    try {
      names = readdirSync(current);
    } catch {
      continue; // The folder vanished while git was working.
    }
    for (const name of names) {
      const path = join(current, name);
      const info = lstatSync(path, { throwIfNoEntry: false });
      if (info === undefined || info.isSymbolicLink()) {
        continue;
      }
      if (info.isDirectory()) {
        pending.push(path);
      } else if (info.isFile()) {
        total += info.size;
      }
    }
  }
}

/**
 * Runs one git step that downloads, and stops it when the folder passes the
 * cap. Resolves when git finishes in time.
 */
async function runCapped(
  entry: HistoryCorpus,
  repoDir: string,
  args: readonly string[],
  options: FetchHistoryOptions,
): Promise<void> {
  const sizeOf = options.sizeOf ?? folderSizeBytes;
  const capBytes = entry.maxDownloadMB * BYTES_PER_MB;
  const controller = new AbortController();
  let overBytes: number | undefined;

  const timer = setInterval(() => {
    if (overBytes !== undefined) {
      return;
    }
    const size = sizeOf(repoDir);
    if (size > capBytes) {
      overBytes = size;
      controller.abort();
    }
  }, options.pollMs ?? DEFAULT_POLL_MS);

  try {
    await options.git(args, repoDir, LONG_TIMEOUT_MS, controller.signal);
  } catch (error) {
    if (overBytes !== undefined) {
      throw new Error(
        `${entry.corpus.name}: stopped at ${String(Math.floor(overBytes / BYTES_PER_MB))} MB, over the ${String(entry.maxDownloadMB)} MB cap`,
        { cause: error },
      );
    }
    throw error;
  } finally {
    clearInterval(timer);
  }
}

/** Removes `repoDir`, after checking it is a direct child of `cacheDir`. */
function removeUnfinished(cacheDir: string, name: string): void {
  const repoDir = join(cacheDir, name);
  if (relative(cacheDir, repoDir) !== name) {
    throw new Error(`${name}: corpus folder must be inside the cache`);
  }
  // rmSync on a link removes the link itself, never what it points to.
  rmSync(repoDir, { recursive: true, force: true, maxRetries: 3 });
}

async function isFinished(
  entry: HistoryCorpus,
  repoDir: string,
  git: HistoryGitRunner,
): Promise<boolean> {
  const info = lstatSync(repoDir, { throwIfNoEntry: false });
  if (info === undefined || info.isSymbolicLink() || !info.isDirectory()) {
    return false;
  }
  try {
    const marker = readFileSync(
      join(repoDir, ".git", HISTORY_MARKER),
      "utf8",
    ).trim();
    if (marker !== entry.corpus.commit) {
      return false;
    }
    const head = await git(
      ["rev-parse", "--verify", "--quiet", "HEAD"],
      repoDir,
      SHORT_TIMEOUT_MS,
    );
    return head.trim() === entry.corpus.commit;
  } catch {
    return false;
  }
}

async function requireBackfill(
  entry: HistoryCorpus,
  repoDir: string,
  git: HistoryGitRunner,
): Promise<void> {
  try {
    await git(["backfill", "-h"], repoDir, SHORT_TIMEOUT_MS);
  } catch (error) {
    // `git backfill -h` prints usage and exits non-zero when the command exists.
    const message = error instanceof Error ? error.message : "";
    if (message.includes("not a git command")) {
      throw new Error(
        `${entry.corpus.name}: git backfill is not available. Git 2.49 or newer is needed.`,
        { cause: error },
      );
    }
  }
}

/**
 * Fetches one corpus with history into `<cacheDir>/<name>`. A folder with a
 * good marker is left alone; any other existing folder is deleted first.
 */
export async function fetchHistoryCorpus(
  entry: HistoryCorpus,
  cacheDir: string,
  options: FetchHistoryOptions,
): Promise<HistoryFetchOutcome> {
  const { corpus, depth } = entry;
  const { git, log } = options;
  const name = corpus.name;
  const repoDir = join(cacheDir, name);
  if (!NAME_PATTERN.test(name) || relative(cacheDir, repoDir) !== name) {
    throw new Error(
      `${name.slice(0, 64)}: corpus folder must be inside the cache`,
    );
  }
  const short = corpus.commit.slice(0, 7);

  if (await isFinished(entry, repoDir, git)) {
    log(`${name}: up to date at ${short}`);
    return "up-to-date";
  }
  if (lstatSync(repoDir, { throwIfNoEntry: false }) !== undefined) {
    log(`${name}: deleting an unfinished folder`);
    removeUnfinished(cacheDir, name);
  }

  mkdirSync(cacheDir, { recursive: true });
  log(`${name}: git init`);
  await git(["init", "-q", "--", repoDir], cacheDir, SHORT_TIMEOUT_MS);
  if (depth !== undefined) {
    await requireBackfill(entry, repoDir, git);
  }
  await git(["remote", "add", "origin", corpus.url], repoDir, SHORT_TIMEOUT_MS);
  log(`${name}: sparse checkout of ${corpus.docsPath}`);
  await git(
    ["sparse-checkout", "set", "--", corpus.docsPath],
    repoDir,
    SHORT_TIMEOUT_MS,
  );

  const fetchArgs =
    depth === undefined
      ? ["fetch", "--quiet", "--no-tags", "origin", corpus.commit]
      : [
          "fetch",
          "--quiet",
          "--filter=blob:none",
          `--depth=${String(depth)}`,
          "--no-tags",
          "origin",
          corpus.commit,
        ];
  log(
    depth === undefined
      ? `${name}: fetching the full history of ${short}`
      : `${name}: fetching ${short} with ${String(depth)} commits, no file contents yet`,
  );
  await runCapped(entry, repoDir, fetchArgs, options);

  log(`${name}: checking out ${corpus.branch}`);
  await runCapped(
    entry,
    repoDir,
    ["checkout", "--quiet", "--force", "-B", corpus.branch, corpus.commit],
    options,
  );

  if (depth !== undefined) {
    log(`${name}: downloading the docs files of the older commits`);
    await runCapped(entry, repoDir, ["backfill", "--sparse"], options);
  }

  const head = await git(["rev-parse", "HEAD"], repoDir, SHORT_TIMEOUT_MS);
  if (head.trim() !== corpus.commit) {
    throw new Error(
      `${name}: HEAD is ${head.trim().slice(0, 7)} after checkout, expected ${short}`,
    );
  }
  writeFileSync(join(repoDir, ".git", HISTORY_MARKER), `${corpus.commit}\n`);
  log(`${name}: fetched ${short}`);
  return "fetched";
}

/** Fetches each corpus in order, one at a time. */
export async function fetchAllHistoryCorpora(
  entries: readonly HistoryCorpus[],
  cacheDir: string,
  options: FetchHistoryOptions,
): Promise<void> {
  for (const entry of entries) {
    await fetchHistoryCorpus(entry, cacheDir, options);
  }
}
