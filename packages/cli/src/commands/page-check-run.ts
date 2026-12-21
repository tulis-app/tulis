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
  sumDismissals,
  syntaxForPath,
  usableHistoryState,
  type BuiltIndex,
  type ChangedLines,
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
} from "./check-result.js";
import type { CommandInput } from "./command-input.js";

/** The parts of a run that do not depend on what the check found. */
export type RunBase = Omit<CheckRun, "warnings" | "result">;

/** What `tulis check` and `tulis fix` both learn before they look at the flags. */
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

/**
 * Opens the repo, reads the page and checks it against prod: the part of
 * `tulis check` that `tulis fix` repeats exactly.
 *
 * @throws CheckFileError when the page cannot be used at all.
 */
export async function runPageCheck(
  input: CommandInput,
  options: { readonly file: string; readonly scope: CheckScopeOption },
): Promise<PageCheckRun> {
  const { io } = input;
  const repo = await openRepo(io);
  const read = await readPageFile({
    repoRoot: repo.root,
    absolutePath: resolve(io.cwd, options.file),
    maxFileSize: repo.config.maxFileSize,
  });
  switch (read.kind) {
    case "missing":
    case "not-a-file":
    case "link":
    case "outside-repo":
    case "bad-name":
      throw new CheckFileError(read.kind, options.file);
    case "read":
    case "too-large":
      break;
  }

  const decisions = await loadDecisions(repo.root);
  const notes = [...repo.notes, ...decisions.warnings];
  const index = await buildProdIndex(repo, input);
  const base: RunBase = {
    file: read.path,
    scopeOption: options.scope,
    prodBranch: index.prod.branch,
    prodRef: index.prod.ref,
    prodCommit: index.prod.commit,
    prodDocs: countAnalysed(index),
    notes,
  };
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
  const cache = await openCache(
    await findCacheLocation(repo.runner),
    createCacheKey(repo.groups),
  );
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
  if (options.scope === "changed") {
    changedLines = await findChangedLines({
      runner: repo.runner,
      prodCommit: index.prod.commit,
      path: read.path,
      text: read.text,
      maxFileSize: repo.config.maxFileSize,
    });
    linesChecked = toLinesChecked(changedLines);
  }

  // Only reads what `tulis index` stored. A shallow clone never uses it.
  const shallow =
    index.recency.kind === "equal" && index.recency.reason === "shallow-clone";
  const history = shallow
    ? undefined
    : usableHistoryState(await readHistoryState(cache), repo.config);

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
    dismissals: sumDismissals(decisions.writers),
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
