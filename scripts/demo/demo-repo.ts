import {
  copyFile,
  lstat,
  mkdir,
  readFile,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { createGitRunner, type GitRunner } from "../corpora/fetch-corpus.ts";
import { SNAPSHOT_CORPORA } from "../snapshots/snapshot-types.ts";

/** The demo page, repo-relative with forward slashes (as git names it). */
export const DEMO_PAGE_PATH = "doc/ci/runners/rotate-runner-token.md";
export const DEMO_BRANCH = "demo";
/** Where the demo repo lives, relative to the Tulis repo root. */
export const DEMO_DIR_PARTS = [".cache", "demo", "gitlab"] as const;

const GIT_TIMEOUT_MS = 60 * 1000;
const COMMIT_PATTERN = /^[0-9a-f]{40}$/;
const DEMO_IDENTITY = [
  "-c",
  "user.name=Tulis Demo",
  "-c",
  "user.email=demo@tulis.invalid",
];

export interface PrepareDemoRepoOptions {
  /** The Tulis repo root. The demo repo goes in `.cache/demo/gitlab` under it. */
  readonly repoRoot: string;
  /** The cached GitLab corpus clone. Never written to. */
  readonly corpusDir: string;
  readonly pageText: string;
  /** Default: the hardened runner from the corpora scripts. */
  readonly runGit?: GitRunner;
}

export interface DemoRepo {
  readonly dir: string;
  /** The page, repo-relative. */
  readonly page: string;
}

function gitlabConfigYaml(): string {
  const corpus = SNAPSHOT_CORPORA.find((entry) => entry.name === "gitlab");
  if (corpus === undefined) {
    throw new Error("The GitLab corpus settings are missing.");
  }
  return corpus.configYaml;
}

async function isRealDirectory(path: string): Promise<boolean> {
  try {
    return (await lstat(path)).isDirectory();
  } catch {
    return false;
  }
}

async function isFile(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isFile();
  } catch {
    return false;
  }
}

/**
 * Checks that each of the folders from `.cache` down to the demo folder is
 * either missing or a real folder (not a link, not a file), so nothing outside
 * the repo is ever deleted or written. Returns whether the demo folder exists.
 */
async function checkDemoPath(repoRoot: string): Promise<boolean> {
  let current = repoRoot;
  let exists = true;
  for (const part of DEMO_DIR_PARTS) {
    current = join(current, part);
    let info;
    try {
      info = await lstat(current);
    } catch {
      exists = false;
      break;
    }
    if (!info.isDirectory()) {
      throw new Error(
        `${current} is not a real folder (it is a link or a file), so the demo will not use it. Delete it and run again.`,
      );
    }
  }
  return exists;
}

async function readText(path: string): Promise<string | undefined> {
  try {
    return await readFile(path, "utf8");
  } catch {
    return undefined;
  }
}

async function mainCommit(
  git: GitRunner,
  dir: string,
): Promise<string | undefined> {
  try {
    const output = await git(
      ["rev-parse", "--verify", "-q", "refs/heads/main^{commit}"],
      dir,
      GIT_TIMEOUT_MS,
    );
    return output.trim();
  } catch {
    return undefined;
  }
}

/** True when the folder is a demo repo for this corpus, with main at `commit`. */
async function canReuse(
  git: GitRunner,
  dir: string,
  objectsDir: string,
  commit: string,
): Promise<boolean> {
  if (!(await isRealDirectory(join(dir, ".git")))) {
    return false;
  }
  const alternates = await readText(
    join(dir, ".git", "objects", "info", "alternates"),
  );
  if (alternates?.trim() !== objectsDir) {
    return false;
  }
  return (await mainCommit(git, dir)) === commit;
}

async function createEmptyRepo(
  git: GitRunner,
  dir: string,
  objectsDir: string,
): Promise<void> {
  await mkdir(dirname(dir), { recursive: true });
  await git(["init", "-q", "--", dir], dirname(dir), GIT_TIMEOUT_MS);
  const infoDir = join(dir, ".git", "objects", "info");
  await mkdir(infoDir, { recursive: true });
  await writeFile(join(infoDir, "alternates"), `${objectsDir}\n`);
}

/**
 * Makes (or reuses) the demo repo: it borrows the corpus's objects, has
 * `main` at the corpus HEAD, and a branch `demo` with one commit on top of
 * `main` that adds the demo page. Reuse keeps `.git/tulis/` (the index cache).
 */
export async function prepareDemoRepo(
  options: PrepareDemoRepoOptions,
): Promise<DemoRepo> {
  const repoRoot = resolve(options.repoRoot);
  const corpusDir = resolve(options.corpusDir);
  const git = options.runGit ?? createGitRunner();
  if (!(await isRealDirectory(join(corpusDir, ".git")))) {
    throw new Error(
      `GitLab corpus not found at ${corpusDir}. Run pnpm corpora first.`,
    );
  }
  const exists = await checkDemoPath(repoRoot);
  const dir = join(repoRoot, ...DEMO_DIR_PARTS);
  const objectsDir = join(corpusDir, ".git", "objects");

  const commit = (
    await git(
      ["rev-parse", "--verify", "HEAD^{commit}"],
      corpusDir,
      GIT_TIMEOUT_MS,
    )
  ).trim();
  if (!COMMIT_PATTERN.test(commit)) {
    throw new Error(`The GitLab corpus at ${corpusDir} has no usable commit.`);
  }

  if (exists && !(await canReuse(git, dir, objectsDir, commit))) {
    await rm(dir, {
      recursive: true,
      force: true,
      maxRetries: 5,
      retryDelay: 100,
    });
  }
  if (!(await isRealDirectory(join(dir, ".git")))) {
    await createEmptyRepo(git, dir, objectsDir);
  }

  const shallow = join(corpusDir, ".git", "shallow");
  if (await isFile(shallow)) {
    await copyFile(shallow, join(dir, ".git", "shallow"));
  } else {
    await rm(join(dir, ".git", "shallow"), { force: true });
  }
  await git(["update-ref", "refs/heads/main", commit], dir, GIT_TIMEOUT_MS);
  await mkdir(join(dir, ".tulis"), { recursive: true });
  await writeFile(join(dir, ".tulis", "config.yaml"), gitlabConfigYaml());

  const pagePath = join(dir, ...DEMO_PAGE_PATH.split("/"));
  await mkdir(dirname(pagePath), { recursive: true });
  await writeFile(pagePath, options.pageText);

  // The demo branch restarts at main each run, so it has exactly one commit.
  const branchRef = `refs/heads/${DEMO_BRANCH}`;
  await git(["symbolic-ref", "HEAD", branchRef], dir, GIT_TIMEOUT_MS);
  await git(["read-tree", "main"], dir, GIT_TIMEOUT_MS);
  await git(["add", "--", DEMO_PAGE_PATH], dir, GIT_TIMEOUT_MS);
  const tree = (await git(["write-tree"], dir, GIT_TIMEOUT_MS)).trim();
  const demoCommit = (
    await git(
      [
        ...DEMO_IDENTITY,
        "commit-tree",
        tree,
        "-p",
        commit,
        "-m",
        "Add the demo page",
      ],
      dir,
      GIT_TIMEOUT_MS,
    )
  ).trim();
  await git(["update-ref", branchRef, demoCommit], dir, GIT_TIMEOUT_MS);
  return { dir, page: DEMO_PAGE_PATH };
}
