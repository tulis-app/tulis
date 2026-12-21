import {
  collectCheckEvidence,
  createPageLocator,
  evidenceRequestsFor,
} from "@tulis/pena";
import { readCliVersion } from "../version.js";
import {
  orderReportedFlags,
  type CheckFormat,
  type CheckResult,
  type CheckRun,
  type CheckScopeOption,
  type CheckWarning,
  type ReportedFlag,
} from "./check-result.js";
import {
  checkWarningLines,
  renderCheckJson,
  renderCheckText,
} from "./check-output.js";
import { writeLines, type CommandInput } from "./command-input.js";
import { runPageCheck } from "./page-check-run.js";

export interface CheckCommandOptions {
  /** The page as the writer typed it. */
  readonly file: string;
  readonly scope: CheckScopeOption;
  readonly format: CheckFormat;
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
  const run = await runPageCheck(input, {
    file: options.file,
    scope: options.scope,
  });
  if (run.kind === "not-checked") {
    printRun(
      input,
      {
        ...run.base,
        warnings: [],
        result: { kind: "not-checked", reason: run.reason },
      },
      options.format,
    );
    return 0;
  }
  const { base, repo, index, read, page, linesChecked } = run;
  const finish = (
    result: CheckResult,
    warnings: readonly CheckWarning[],
  ): number => {
    printRun(input, { ...base, warnings, result }, options.format);
    return 0;
  };
  const warnings: CheckWarning[] = [...run.warnings];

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
  warnings.push(...run.ignoreWarnings);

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
