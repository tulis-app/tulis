import { availableParallelism } from "node:os";
import { statSync } from "node:fs";
import { basename, dirname, resolve } from "node:path";
import {
  ReviewFileError,
  buildReview,
  carryDecisions,
  collectRepoSpellings,
  findCandidates,
  parseReviewFile,
  readExampleLines,
  readReviewText,
  renderReviewFile,
  writeReviewText,
  type CandidateGroup,
  type CollectedRepo,
  type ExampleRef,
  type ReviewDecisions,
} from "@tulis/pena";
import { MissingFolderError } from "../error-message.js";
import { FAILED_EXIT_CODE, failWithJson, printJson } from "../json-output.js";
import {
  discoverSummaryLines,
  repoTruncatedMessage,
  reviewFileProblemLine,
  reviewFileProblemsMessage,
  sameRepoMessage,
} from "../messages.js";
import { createProgress } from "../progress.js";
import { openRepoIn, type RepoContext } from "../repo-context.js";
import { styleFor } from "../style.js";
import { printLines, writeLines, type CommandInput } from "./command-input.js";
import { DiscoverReviewFileError } from "./discover-errors.js";
import { discoverFields } from "./discover-json.js";

/** Worker threads for reading one repo's docs. */
const DISCOVER_WORKERS = Math.min(4, availableParallelism());

export interface DiscoverOptions {
  /** The folders as typed, at least one. */
  readonly folders: readonly string[];
  /** The review file as typed. */
  readonly out: string;
}

// The sentences Pena's writeReviewText gives for a folder it cannot write in,
// so a run that would fail at the end fails before any repo is read.
const FOLDER_MISSING_REASON =
  "The folder for the review file does not exist, so nothing was written.";
const FOLDER_NOT_A_FOLDER_REASON =
  "The folder for the review file is not a real folder, so nothing was written.";

interface OpenedRepo {
  readonly name: string;
  readonly context: RepoContext;
}

/** Runs a review file read or write; its errors carry the path as typed. */
async function withReviewFile<T>(
  typed: string,
  run: () => Promise<T>,
): Promise<T> {
  try {
    return await run();
  } catch (error) {
    if (error instanceof ReviewFileError) {
      throw new DiscoverReviewFileError(typed, error.reason);
    }
    throw error;
  }
}

/** Stops before any repo is read when the review file's folder is missing or not a folder. */
function checkReviewFolder(typed: string, path: string): void {
  const folder = dirname(path);
  let isFolder: boolean;
  try {
    isFolder = statSync(folder).isDirectory();
  } catch {
    throw new DiscoverReviewFileError(typed, FOLDER_MISSING_REASON);
  }
  if (!isFolder) {
    throw new DiscoverReviewFileError(typed, FOLDER_NOT_A_FOLDER_REASON);
  }
}

/** The earlier decisions, or undefined when there is no file. Null when the file has problems (already shown). */
async function readEarlierDecisions(
  input: CommandInput,
  typed: string,
  path: string,
): Promise<ReviewDecisions | undefined | null> {
  const text = await withReviewFile(typed, () => readReviewText(path));
  if (text === null) {
    checkReviewFolder(typed, path);
    return undefined;
  }
  const parsed = parseReviewFile(text);
  if (parsed.errors.length === 0) {
    return parsed.decisions;
  }
  const lines = [
    reviewFileProblemsMessage(typed),
    ...parsed.errors.map((issue) => reviewFileProblemLine(issue)),
  ];
  if (input.json) {
    const message = lines.join("\n");
    const problem = { code: "review-file-problem", message } as const;
    failWithJson(input, problem, input.collected);
  } else {
    writeLines(input.io, lines);
  }
  return null;
}

/** Notes and warnings go to stderr at once, or with `--format json` are kept. */
function note(input: CommandInput, lines: readonly string[]): void {
  if (input.json) {
    input.collected.push(...lines);
  } else {
    writeLines(input.io, lines);
  }
}

/** Opens each folder; a folder in a repo already opened is skipped. */
async function openRepos(
  input: CommandInput,
  folders: readonly string[],
): Promise<OpenedRepo[]> {
  const opened: OpenedRepo[] = [];
  const roots = new Map<string, string>();
  const nameCounts = new Map<string, number>();
  for (const folder of folders) {
    const context = await openRepoIn(input.io, folder);
    const earlier = roots.get(context.root);
    if (earlier !== undefined) {
      note(input, [sameRepoMessage(folder, earlier)]);
      continue;
    }
    roots.set(context.root, folder);
    note(input, context.notes);
    const base = basename(context.root);
    const seen = (nameCounts.get(base) ?? 0) + 1;
    nameCounts.set(base, seen);
    opened.push({
      name: seen === 1 ? base : `${base} (${String(seen)})`,
      context,
    });
  }
  return opened;
}

async function collectRepo(
  input: CommandInput,
  repo: OpenedRepo,
): Promise<{ collected: CollectedRepo; skipped: number }> {
  const progress = createProgress(input.io.stderr);
  let collected: CollectedRepo;
  try {
    collected = await collectRepoSpellings({
      runner: repo.context.runner,
      config: repo.context.config,
      repo: repo.name,
      workers: DISCOVER_WORKERS,
      onProgress: (p) => {
        progress.report(p);
      },
    });
  } finally {
    progress.done();
  }
  let skipped = 0;
  for (const count of collected.skipped.values()) {
    skipped += count;
  }
  if (collected.truncated) {
    note(input, [repoTruncatedMessage(repo.name)]);
  }
  return { collected, skipped };
}

/** Every example ref the candidates hold for one repo. */
function refsForRepo(
  candidates: readonly CandidateGroup[],
  name: string,
): ExampleRef[] {
  const refs: ExampleRef[] = [];
  for (const candidate of candidates) {
    for (const spelling of candidate.spellings) {
      for (const count of spelling.repos) {
        if (count.repo === name) refs.push(...count.examples);
      }
      for (const form of spelling.forms) {
        for (const count of form.repos) {
          if (count.repo === name) refs.push(...count.examples);
        }
      }
    }
  }
  return refs;
}

/** The local date as YYYY-MM-DD. */
function localDate(date: Date): string {
  const year = String(date.getFullYear()).padStart(4, "0");
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

/** `tulis discover <folder...>`: saves words spelled more than one way to a review file. */
export async function runDiscoverCommand(
  input: CommandInput,
  options: DiscoverOptions,
): Promise<number> {
  const { io, now } = input;
  if (io.cwd === "") {
    throw new MissingFolderError();
  }
  const outPath = resolve(io.cwd, options.out);

  const earlier = await readEarlierDecisions(input, options.out, outPath);
  if (earlier === null) {
    return FAILED_EXIT_CODE;
  }

  const repos = await openRepos(input, options.folders);
  const results = [];
  for (const repo of repos) {
    results.push(await collectRepo(input, repo));
  }
  const collected = results.map((result) => result.collected);

  const candidates = findCandidates(collected);
  const exampleLines = new Map<string, Map<string, string>>();
  for (const repo of repos) {
    const refs = refsForRepo(candidates, repo.name);
    const lines = await readExampleLines(
      repo.context.runner,
      refs,
      repo.context.config.maxFileSize,
    );
    exampleLines.set(repo.name, new Map(lines));
  }

  const fresh = buildReview({
    repos: collected.map((repo) => ({
      name: repo.repo,
      commit: repo.prodCommit,
      docs: repo.docsCounted,
    })),
    candidates,
    exampleLines,
  });
  const carried =
    earlier === undefined
      ? { review: fresh, kept: 0, notFound: 0 }
      : carryDecisions(fresh, earlier);
  const text = renderReviewFile(carried.review, {
    generatedOn: localDate(now()),
  });
  await withReviewFile(options.out, () => writeReviewText(outPath, text));

  const undecided = carried.review.candidates.some(
    (candidate) => !candidate.notFound && candidate.decision === undefined,
  );
  if (input.json) {
    const fields = discoverFields({
      reviewFile: options.out,
      kept: carried.kept,
      notFound: carried.notFound,
      undecided,
      repos: results,
      candidates,
      review: carried.review,
      exampleLines,
    });
    printJson(input, input.collected, fields);
    return 0;
  }
  const summary = discoverSummaryLines(
    {
      groups: candidates.length,
      repos: results.map(({ collected: repo, skipped }) => ({
        name: repo.repo,
        docs: repo.docsCounted,
        skipped,
      })),
      path: options.out,
      kept: carried.kept,
      notFound: carried.notFound,
      undecided,
    },
    styleFor(io.stdout, io.env),
  );
  printLines(io, summary);
  return 0;
}
