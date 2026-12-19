import { resolve } from "node:path";
import {
  buildIndex,
  checkPage,
  collectCheckEvidence,
  createCacheKey,
  createDocSelector,
  createPageLocator,
  evidenceRequestsFor,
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
  type ProdCopy,
} from "@tulis/pena";
import { createProgress } from "../progress.js";
import { openRepo, type RepoContext } from "../repo-context.js";
import { readCliVersion } from "../version.js";
import {
  orderReportedFlags,
  CheckFileError,
  type CheckFormat,
  type CheckResult,
  type CheckRun,
  type CheckScopeOption,
  type CheckWarning,
  type LinesChecked,
  type NotCheckedReason,
  type ReportedFlag,
} from "./check-result.js";
import {
  checkWarningLines,
  renderCheckJson,
  renderCheckText,
} from "./check-output.js";
import { writeLines, type CommandInput } from "./command-input.js";

export interface CheckCommandOptions {
  /** The page as the writer typed it. */
  readonly file: string;
  readonly scope: CheckScopeOption;
  readonly format: CheckFormat;
}

/** The parts of a run that do not depend on what the check found. */
interface RunBase {
  readonly file: string;
  readonly scopeOption: CheckScopeOption;
  readonly prodBranch: string;
  readonly prodRef: string;
  readonly prodCommit: string;
  readonly prodDocs: number;
  readonly notes: readonly string[];
}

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

function printRun(input: CommandInput, run: CheckRun, format: CheckFormat) {
  const { io } = input;
  if (format === "json") {
    io.stdout.write(renderCheckJson(run, { tulisVersion: readCliVersion() }));
    return;
  }
  io.stdout.write(renderCheckText(run));
  writeLines(io, checkWarningLines(run));
}

/** `tulis check <file>`: checks one page against the house style of prod. */
export async function runCheckCommand(
  input: CommandInput,
  options: CheckCommandOptions,
): Promise<number> {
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
  const finish = (
    result: CheckResult,
    warnings: readonly CheckWarning[],
  ): number => {
    printRun(input, { ...base, warnings, result }, options.format);
    return 0;
  };
  const notChecked = (reason: NotCheckedReason): number =>
    finish({ kind: "not-checked", reason }, []);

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

  const requests = evidenceRequestsFor(page.outcome);
  const templateHashes = [
    ...new Set(page.rewrites.map((rewrite) => rewrite.match.hash)),
  ];
  const evidence = await collectCheckEvidence({
    runner: repo.runner,
    groups: repo.groups,
    index,
    pagePath: read.path,
    requests,
    templates: { hashes: templateHashes, maxFileSize: repo.config.maxFileSize },
  });
  if (requests.length > 0 || templateHashes.length > 0) {
    if (evidence.datesStatus !== "complete") {
      warnings.push({ kind: "evidence-history", status: evidence.datesStatus });
    }
    if (evidence.unavailableDocs > 0) {
      warnings.push({
        kind: "evidence-docs-unavailable",
        count: evidence.unavailableDocs,
      });
    }
  }
  for (const warning of page.ignoreWarnings) {
    warnings.push({ kind: "ignore-comment", warning });
  }
  if (page.moreIgnoreWarnings > 0) {
    warnings.push({
      kind: "more-ignore-comments",
      count: page.moreIgnoreWarnings,
    });
  }

  const locate = createPageLocator(read.text);
  const checkFlags = page.outcome.flags.map((flag): ReportedFlag => ({
    kind: "check",
    flag,
    range: locate(flag.observation.range),
    evidence: evidence.get({
      dimension: flag.verdict.dimension,
      value: flag.winner,
      scope: flag.verdict.scope,
    }),
  }));
  const rewriteFlags = page.rewrites.map((rewrite): ReportedFlag => ({
    kind: "rewrite",
    rewrite,
    range: locate(rewrite.range),
    evidence: evidence.getTemplate(rewrite.match.hash),
  }));
  const flags = orderReportedFlags([...checkFlags, ...rewriteFlags]);
  return finish(
    {
      kind: "checked",
      linesChecked,
      docType: page.docType.from === "none" ? undefined : page.docType.type,
      flags,
      noClearConvention: page.outcome.noClearConvention,
    },
    warnings,
  );
}
