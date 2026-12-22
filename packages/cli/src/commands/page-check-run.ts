import { resolve } from "node:path";
import {
  buildIndex,
  checkPage,
  createCacheKey,
  createDocSelector,
  findCacheLocation,
  findChangedLines,
  loadDecisions,
  loadProdCopy,
  openCache,
  readHistoryState,
  readPageFile,
  resolveBaseCommit,
  sumDismissals,
  syntaxForPath,
  usableHistoryState,
  type BuiltIndex,
  type ChangedLines,
  type HistoryState,
  type PageCheck,
  type ProdCopy,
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

async function buildProdIndex(repo: RepoContext, input: CommandInput) {
  const progress = createProgress(input.io.stderr);
  try {
    return await buildIndex({
      runner: repo.runner,
      config: repo.config,
      groups: repo.groups,
      onProgress: (p) => {
        progress.report(p);
      },
    });
  } finally {
    progress.done();
  }
}

function countAnalysed(index: BuiltIndex): number {
  return index.docs.filter((doc) => doc.outcome === "analysed").length;
}

/** What one run opens once and uses for every page. */
export interface CheckSession {
  readonly repo: RepoContext;
  readonly index: BuiltIndex;
  readonly cache: Awaited<ReturnType<typeof openCache>>;
  /** Full ID of the commit --base named; undefined without --base. */
  readonly baseCommit: string | undefined;
  /** Past edits; undefined when there are none to use. */
  readonly history: HistoryState | undefined;
  readonly dismissals: ReturnType<typeof sumDismissals>;
  /** True when the clone is too shallow to use past edits or tell docs apart by age. */
  readonly shallow: boolean;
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
  const decisions = await loadDecisions(repo.root);
  const index = await buildProdIndex(repo, input);
  const cache = await openCache(
    await findCacheLocation(repo.runner),
    createCacheKey(repo.groups),
  );
  // Only reads what `tulis index` stored. A shallow clone never uses it.
  const shallow =
    index.recency.kind === "equal" && index.recency.reason === "shallow-clone";
  const history = shallow
    ? undefined
    : usableHistoryState(await readHistoryState(cache), repo.config);
  return {
    repo,
    index,
    cache,
    baseCommit,
    history,
    dismissals: sumDismissals(decisions.writers),
    shallow,
    info: {
      scopeOption: scope,
      prodBranch: index.prod.branch,
      prodRef: index.prod.ref,
      prodCommit: index.prod.commit,
      ...(baseCommit === undefined ? {} : { baseCommit }),
      prodDocs: countAnalysed(index),
      notes: [...repo.notes, ...decisions.warnings],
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
  const { repo, index, cache, baseCommit, history } = session;
  const base: RunBase = { ...session.info, file: read.path };
  const notChecked = (reason: NotCheckedReason): PageCheckRun => ({
    kind: "not-checked",
    base,
    reason,
  });

  const syntax = syntaxForPath(read.path);
  if (syntax === undefined) {
    return notChecked({ kind: "not-markdown" });
  }
  if (createDocSelector(repo.config)(read.path) === undefined) {
    return notChecked({ kind: "not-in-docs-set" });
  }
  if (read.kind === "too-large") {
    return notChecked({
      kind: "too-large",
      size: read.size,
      limit: repo.config.maxFileSize,
    });
  }

  const warnings: CheckWarning[] = [];
  const prodCopyResult = await loadProdCopy({
    index,
    cache,
    runner: repo.runner,
    config: repo.config,
    groups: repo.groups,
    path: read.path,
  });
  let prodCopy: ProdCopy | undefined;
  if (prodCopyResult.kind === "found") {
    prodCopy = prodCopyResult.copy;
  } else if (prodCopyResult.kind === "unavailable") {
    warnings.push({
      kind: "prod-copy-unavailable",
      problem: prodCopyResult.problem,
    });
  }

  let linesChecked: LinesChecked = { kind: "whole-page" };
  let changedLines: ChangedLines | undefined;
  if (base.scopeOption === "changed") {
    changedLines = await findChangedLines({
      runner: repo.runner,
      prodCommit: index.prod.commit,
      ...(baseCommit === undefined ? {} : { base: baseCommit }),
      path: read.path,
      text: read.text,
      maxFileSize: repo.config.maxFileSize,
    });
    linesChecked = toLinesChecked(changedLines);
  }

  const page = checkPage({
    index,
    config: repo.config,
    groups: repo.groups,
    path: read.path,
    text: read.text,
    syntax,
    ...(prodCopy === undefined ? {} : { prodCopy }),
    ...(changedLines === undefined ? {} : { changedLines }),
    ...(history === undefined ? {} : { groupSwaps: history.swaps.groups }),
    dismissals: session.dismissals,
  });
  if (page.kind === "too-large") {
    return notChecked({
      kind: "too-large",
      size: page.size,
      limit: repo.config.maxFileSize,
    });
  }
  if (page.kind === "skipped") {
    return notChecked({ kind: "skipped", analysis: page.analysis });
  }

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
