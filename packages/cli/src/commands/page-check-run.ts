import { resolve } from "node:path";
import {
  checkSessionPage,
  openPageCheckSession,
  readPageFile,
  resolveBaseCommit,
  type BuiltIndex,
  type ChangedLines,
  type PageCheck,
  type PageCheckSession,
  type PageToCheck,
} from "@tulis/pena";
import { createProgress } from "../progress.js";
import { openRepo, type RepoContext } from "../repo-context.js";
import {
  CheckFileError,
  type CheckRun,
  type CheckScopeOption,
  type CheckWarning,
  type LinesChecked,
  type NotCheckedReason,
  type RunInfo,
} from "./check-result.js";
import type { CommandInput } from "./command-input.js";

/** The parts of a run that do not depend on what the check found. */
export type RunBase = Omit<CheckRun, "warnings" | "result">;

/** What `tulis check` and `tulis fix` both learn about a page before they look at the flags. */
export type PageCheckRun =
  /** The page was not checked. Never an error: the exit code stays 0. */
  | {
      readonly kind: "not-checked";
      readonly base: RunBase;
      readonly reason: NotCheckedReason;
    }
  | {
      readonly kind: "checked";
      readonly base: RunBase;
      readonly repo: RepoContext;
      readonly index: BuiltIndex;
      /** The page as read: its repo path and its text exactly as on disk. */
      readonly read: { readonly path: string; readonly text: string };
      readonly page: Extract<PageCheck, { kind: "checked" }>;
      readonly linesChecked: LinesChecked;
      /** Warnings found before the check ran, in the order to show them. */
      readonly warnings: readonly CheckWarning[];
      /** Warnings about ignore comments on the page, shown after the others. */
      readonly ignoreWarnings: readonly CheckWarning[];
    };

function toLinesChecked(changed: ChangedLines): LinesChecked {
  switch (changed.kind) {
    case "new-file":
      return { kind: "new-file" };
    case "changed":
      return { kind: "changed" };
    case "whole-file":
      return { kind: "whole-page-fallback", reason: changed.reason };
  }
}

/** What one run opens once and uses for every page. */
export interface CheckSession extends PageCheckSession {
  readonly repo: RepoContext;
  /** Full ID of the commit --base named; undefined without --base. */
  readonly baseCommit: string | undefined;
  readonly info: RunInfo;
}

/** A page that was read and can be looked at. */
export type ReadPage = Extract<
  Awaited<ReturnType<typeof readPageFile>>,
  { kind: "read" | "too-large" }
>;

/** @throws CheckFileError when the page cannot be used at all. */
async function readPage(
  repo: RepoContext,
  cwd: string,
  typed: string,
): Promise<ReadPage> {
  const read = await readPageFile({
    repoRoot: repo.root,
    absolutePath: resolve(cwd, typed),
    maxFileSize: repo.config.maxFileSize,
  });
  switch (read.kind) {
    case "missing":
    case "not-a-file":
    case "link":
    case "outside-repo":
    case "bad-name":
      throw new CheckFileError(read.kind, typed);
    case "read":
    case "too-large":
      return read;
  }
}

/** Every page in the order typed, each repo path once. */
async function readPages(
  repo: RepoContext,
  cwd: string,
  files: readonly string[],
): Promise<ReadPage[]> {
  const pages = new Map<string, ReadPage>();
  for (const typed of files) {
    const page = await readPage(repo, cwd, typed);
    pages.set(page.path, page);
  }
  return [...pages.values()];
}

async function openSession(
  input: CommandInput,
  repo: RepoContext,
  scope: CheckScopeOption,
  baseCommit: string | undefined,
): Promise<CheckSession> {
  const progress = createProgress(input.io.stderr);
  let session: PageCheckSession;
  try {
    session = await openPageCheckSession(repo, {
      onProgress: (p) => {
        progress.report(p);
      },
    });
  } finally {
    progress.done();
  }
  const { prod } = session.index;
  return {
    ...session,
    repo,
    baseCommit,
    info: {
      scopeOption: scope,
      prodBranch: prod.branch,
      prodRef: prod.ref,
      prodCommit: prod.commit,
      ...(baseCommit === undefined ? {} : { baseCommit }),
      notes: [...repo.notes, ...session.decisionWarnings],
    },
  };
}

/**
 * The part of a run done once: opens the repo, reads every page, then learns
 * the house style from prod.
 *
 * @throws CheckFileError when any page cannot be used at all, before anything
 * slow is done.
 */
export async function startPageChecks(
  input: CommandInput,
  options: {
    readonly files: readonly string[];
    readonly scope: CheckScopeOption;
    /** The commit or branch given with --base, as typed. */
    readonly base?: string | undefined;
  },
): Promise<{
  readonly session: CheckSession;
  readonly pages: readonly ReadPage[];
}> {
  const repo = await openRepo(input.io);
  // Before anything slow, so a mistyped name always stops the run.
  const baseCommit =
    options.base === undefined
      ? undefined
      : await resolveBaseCommit(repo.runner, options.base);
  const pages = await readPages(repo, input.io.cwd, options.files);
  const session = await openSession(input, repo, options.scope, baseCommit);
  return { session, pages };
}

/** The part of a run done for each page: checks it against prod. */
export async function checkReadPage(
  session: CheckSession,
  read: ReadPage,
): Promise<PageCheckRun> {
  const { repo, index, baseCommit } = session;
  const base: RunBase = { ...session.info, file: read.path };
  const content: PageToCheck["content"] =
    read.kind === "read"
      ? { kind: "text", text: read.text }
      : { kind: "too-large", size: read.size };
  const result = await checkSessionPage(
    session,
    { path: read.path, content },
    {
      scope: base.scopeOption,
      ...(baseCommit === undefined ? {} : { baseCommit }),
    },
  );
  if (result.kind === "not-checked") {
    return { kind: "not-checked", base, reason: result.reason };
  }
  if (read.kind !== "read") {
    throw new Error("A page that was not read cannot have been checked.");
  }

  const { page, changedLines, prodCopyProblem } = result;
  const warnings: CheckWarning[] =
    prodCopyProblem === undefined
      ? []
      : [{ kind: "prod-copy-unavailable", problem: prodCopyProblem }];
  const linesChecked: LinesChecked =
    changedLines === undefined
      ? { kind: "whole-page" }
      : toLinesChecked(changedLines);

  const ignoreWarnings: CheckWarning[] = page.ignoreWarnings.map(
    (warning): CheckWarning => ({ kind: "ignore-comment", warning }),
  );
  if (page.moreIgnoreWarnings > 0) {
    ignoreWarnings.push({
      kind: "more-ignore-comments",
      count: page.moreIgnoreWarnings,
    });
  }
  return {
    kind: "checked",
    base,
    repo,
    index,
    read: { path: read.path, text: read.text },
    page,
    linesChecked,
    warnings,
    ignoreWarnings,
  };
}

/**
 * Opens the repo, reads one page and checks it: what `tulis fix` does before
 * it looks at the flags.
 *
 * @throws CheckFileError when the page cannot be used at all.
 */
export async function runPageCheck(
  input: CommandInput,
  options: { readonly file: string; readonly scope: CheckScopeOption },
): Promise<PageCheckRun> {
  const { session, pages } = await startPageChecks(input, {
    files: [options.file],
    scope: options.scope,
  });
  const [page] = pages;
  if (page === undefined) {
    throw new Error("No page was read");
  }
  return checkReadPage(session, page);
}
