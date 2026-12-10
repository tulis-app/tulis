import { copyFile, mkdir, stat, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { runCli } from "@tulis/cli";
import { createCorpusCopy } from "../bench/corpus-copy.ts";
import { createGitRunner, type GitRunner } from "../corpora/fetch-corpus.ts";
import { resolvePageInside, samplePages } from "./sample-pages.ts";
import { scrubJson } from "./scrub.ts";
import {
  PAGES_PER_CORPUS,
  SNAPSHOT_FORMAT_VERSION,
  type CorpusSnapshot,
  type PageCheck,
  type SnapshotCorpus,
} from "./snapshot-types.ts";

export interface MakeSnapshotOptions {
  readonly corpus: SnapshotCorpus;
  /** The folder that holds the corpus clones (`.cache/corpora`). */
  readonly corporaDir: string;
  /** Pages to check. Default: PAGES_PER_CORPUS. */
  readonly pages?: number;
  /** Progress lines for the person running it. Never doc text. */
  readonly log?: (line: string) => void;
}

export interface CliRun {
  readonly exitCode: number;
  readonly stdout: string;
  readonly stderr: string;
}

const GIT_TIMEOUT_MS = 60 * 1000;
/** Fixed, so nothing in the output depends on today's date. */
const FIXED_NOW = new Date("2026-12-01T00:00:00Z");
/** The sentence Tulis prints when a doc hits its per-doc time limit. */
const TIME_LIMIT_PHRASE = "took too long to read";

function cliEnv(): Record<string, string | undefined> {
  const env: Record<string, string | undefined> = {
    PATH: process.env["PATH"],
  };
  const tulisGit = process.env["TULIS_GIT"];
  if (tulisGit !== undefined) {
    env["TULIS_GIT"] = tulisGit;
  }
  return env;
}

export async function runTulis(cwd: string, args: string[]): Promise<CliRun> {
  let stdout = "";
  let stderr = "";
  const exitCode = await runCli(args, {
    cwd,
    env: cliEnv(),
    stdout: {
      write: (text) => {
        stdout += text;
      },
    },
    stderr: {
      write: (text) => {
        stderr += text;
      },
    },
    now: () => FIXED_NOW,
  });
  return { exitCode, stdout, stderr };
}

function firstLine(text: string): string {
  return text.trim().split(/\r?\n/, 1)[0] ?? "";
}

function seconds(startedAt: number): string {
  return (Math.round((performance.now() - startedAt) / 100) / 10).toFixed(1);
}

/** Exported so a test can feed it the time-limit sentence directly. */
export function failIfTimedOut(
  corpus: string,
  run: { readonly stderr: string },
): void {
  if (run.stderr.includes(TIME_LIMIT_PHRASE)) {
    throw new Error(
      `${corpus}: a doc hit Tulis's time limit, so the results would depend on machine speed. Rerun on a quieter machine.`,
    );
  }
}

export async function runRequired(
  corpus: string,
  cwd: string,
  args: string[],
): Promise<CliRun> {
  const run = await runTulis(cwd, args);
  if (run.exitCode !== 0) {
    throw new Error(
      `${corpus}: tulis ${args[0] ?? ""} exited with code ${String(run.exitCode)}: ${firstLine(run.stderr)}`,
    );
  }
  failIfTimedOut(corpus, run);
  return run;
}

function parseJson(text: string, what: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch (error) {
    // The text itself is never shown: it may hold doc text.
    throw new Error(`${what}: the output was not valid JSON.`, {
      cause: error,
    });
  }
}

async function isFile(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isFile();
  } catch {
    return false;
  }
}

/** Makes the copy look like the corpus: shallow, on main, index filled in. */
export async function prepareCopy(
  git: GitRunner,
  corpusDir: string,
  copyDir: string,
): Promise<string> {
  await git(
    ["symbolic-ref", "HEAD", "refs/heads/main"],
    copyDir,
    GIT_TIMEOUT_MS,
  );
  const shallow = join(corpusDir, ".git", "shallow");
  if (await isFile(shallow)) {
    await copyFile(shallow, join(copyDir, ".git", "shallow"));
  }
  await git(["read-tree", "main"], copyDir, GIT_TIMEOUT_MS);
  const commit = await git(
    ["rev-parse", "--verify", "main^{commit}"],
    copyDir,
    GIT_TIMEOUT_MS,
  );
  return commit.trim();
}

export async function listDocPages(
  git: GitRunner,
  copyDir: string,
  docsPath: string,
): Promise<string[]> {
  const listing = await git(
    ["ls-tree", "-r", "--name-only", "-z", "main", "--", `${docsPath}/`],
    copyDir,
    GIT_TIMEOUT_MS,
  );
  return listing
    .split("\0")
    .filter((path) => path.endsWith(".md") || path.endsWith(".mdx"));
}

/** Exported so a test can check the page bytes written are the stored ones. */
export async function writePages(
  git: GitRunner,
  copyDir: string,
  pages: readonly string[],
): Promise<void> {
  for (const page of pages) {
    const target = resolvePageInside(copyDir, page);
    const text = await git(
      ["cat-file", "blob", `main:${page}`],
      copyDir,
      GIT_TIMEOUT_MS,
    );
    await mkdir(dirname(target), { recursive: true });
    await writeFile(target, text);
  }
}

async function checkPages(
  corpus: string,
  copyDir: string,
  pages: readonly string[],
): Promise<PageCheck[]> {
  const checks: PageCheck[] = [];
  for (const page of pages) {
    const run = await runTulis(copyDir, [
      "check",
      page,
      "--scope",
      "file",
      "--format",
      "json",
    ]);
    failIfTimedOut(corpus, run);
    const result =
      run.stdout.trim() === ""
        ? null
        : scrubJson(parseJson(run.stdout, `${corpus}: check of ${page}`));
    checks.push({ file: page, exitCode: run.exitCode, result });
  }
  return checks.sort((a, b) =>
    a.file < b.file ? -1 : a.file > b.file ? 1 : 0,
  );
}

/**
 * Runs the real Tulis CLI on a throwaway copy of one corpus and records the
 * scrubbed report and the checks of a stable sample of pages.
 */
export async function makeCorpusSnapshot(
  options: MakeSnapshotOptions,
): Promise<CorpusSnapshot> {
  const { corpus } = options;
  const log = options.log ?? ((): void => undefined);
  const git = createGitRunner();
  const corpusDir = join(options.corporaDir, corpus.name);
  const copy = await createCorpusCopy({
    corpusDir,
    configYaml: corpus.configYaml,
    runGit: git,
  });
  try {
    const commit = await prepareCopy(git, corpusDir, copy.dir);
    const all = await listDocPages(git, copy.dir, corpus.docsPath);
    const pages = samplePages(all, options.pages ?? PAGES_PER_CORPUS);
    await writePages(git, copy.dir, pages);
    log(
      `${corpus.name}: found ${String(all.length)} docs, sampled ${String(pages.length)} pages`,
    );

    let startedAt = performance.now();
    await runRequired(corpus.name, copy.dir, ["index"]);
    log(`${corpus.name}: indexed in ${seconds(startedAt)} s`);

    startedAt = performance.now();
    const report = await runRequired(corpus.name, copy.dir, [
      "report",
      "--format",
      "json",
    ]);
    const reportJson = parseJson(report.stdout, `${corpus.name}: report`);
    log(`${corpus.name}: report made in ${seconds(startedAt)} s`);

    startedAt = performance.now();
    const checks = await checkPages(corpus.name, copy.dir, pages);
    log(
      `${corpus.name}: checked ${String(pages.length)} pages in ${seconds(startedAt)} s`,
    );

    return {
      formatVersion: SNAPSHOT_FORMAT_VERSION,
      corpus: corpus.name,
      commit,
      report: scrubJson(reportJson),
      checks,
    };
  } finally {
    await copy.remove();
  }
}
