import {
  collectCheckEvidence,
  createPageLocator,
  evidenceRequestsFor,
  TEMPLATE_REWRITE_CHECK,
  type CheckEvidence,
  type StatsEvent,
} from "@tulis/pena";
import { evidenceHistoryMessage, shallowCloneMessage } from "../messages.js";
import { recordUsage } from "../record-usage.js";
import { styleFor } from "../style.js";
import { readCliVersion } from "../version.js";
import {
  breakLogCommands,
  escapeLogCommandsInJson,
  inGitHubActions,
} from "../workflow-log.js";
import { githubStderrLines, renderCheckGithub } from "./check-github.js";
import {
  flagLevel,
  meetsFailLevel,
  orderReportedFlags,
  type CheckFormat,
  type CheckReport,
  type CheckScopeOption,
  type CheckWarning,
  type FailOn,
  type PageResult,
  type ReportedFlag,
} from "./check-result.js";
import {
  checkReportWarningLines,
  renderCheckJson,
  renderCheckReportText,
} from "./check-output.js";
import { writeLines, type CommandInput } from "./command-input.js";
import {
  checkReadPage,
  startPageChecks,
  type CheckSession,
  type PageCheckRun,
} from "./page-check-run.js";

export interface CheckCommandOptions {
  /** The pages as the writer typed them. */
  readonly files: readonly string[];
  readonly scope: CheckScopeOption;
  /** The commit or branch given with --base, as typed. */
  readonly base: string | undefined;
  readonly format: CheckFormat;
  readonly failOn: FailOn;
}

/** How far the prod history could be read to find the newest examples. */
type HistoryStatus = CheckEvidence["datesStatus"];

/** What to report for one page: its flags with their places and examples. */
async function pageResult(
  run: PageCheckRun,
): Promise<{ page: PageResult; historyStatus: HistoryStatus }> {
  if (run.kind === "not-checked") {
    return {
      page: {
        file: run.base.file,
        warnings: [],
        result: { kind: "not-checked", reason: run.reason },
      },
      historyStatus: "complete",
    };
  }
  const { base, repo, index, read, page, linesChecked } = run;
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
  if (evidence.unavailableDocs > 0) {
    warnings.push({
      kind: "evidence-docs-unavailable",
      count: evidence.unavailableDocs,
    });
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
  return {
    page: {
      file: base.file,
      warnings,
      result: {
        kind: "checked",
        linesChecked,
        docType: page.docType.from === "none" ? undefined : page.docType.type,
        flags,
        noClearConvention: page.outcome.noClearConvention,
      },
    },
    historyStatus: evidence.datesStatus,
  };
}

/** The lines about the whole run, each said once however many pages it touches. */
function runNotes(
  session: CheckSession,
  historyStatuses: ReadonlySet<HistoryStatus>,
): string[] {
  const { info, shallow } = session;
  const notes = [...info.notes];
  if (shallow) {
    notes.push(shallowCloneMessage());
  }
  for (const status of ["limited", "unavailable"] as const) {
    if (historyStatuses.has(status)) {
      notes.push(evidenceHistoryMessage(status));
    }
  }
  return notes;
}

function printReport(
  input: CommandInput,
  report: CheckReport,
  format: CheckFormat,
): void {
  const { io } = input;
  const inActions = inGitHubActions(io.env);
  switch (format) {
    case "json": {
      const json = renderCheckJson(report, { tulisVersion: readCliVersion() });
      io.stdout.write(inActions ? escapeLogCommandsInJson(json) : json);
      return;
    }
    case "github":
      io.stdout.write(renderCheckGithub(report, { inActions }));
      writeLines(io, githubStderrLines(report));
      return;
    case "text": {
      const text = renderCheckReportText(report, styleFor(io.stdout, io.env));
      io.stdout.write(inActions ? breakLogCommands(text) : text);
      const warnings = checkReportWarningLines(report);
      if (warnings.length > 0) {
        const { dim } = styleFor(io.stderr, io.env);
        writeLines(io, ["", ...warnings.map((line) => dim(line))]);
      }
    }
  }
}

/** The shown flags of each page that was checked, for the local stats. */
function checkEvent(pages: readonly PageResult[]): StatsEvent {
  return {
    kind: "check",
    pages: pages.flatMap(({ result }) =>
      result.kind === "checked"
        ? [
            result.flags.map((reported) => ({
              check:
                reported.kind === "check"
                  ? reported.flag.verdict.dimension
                  : TEMPLATE_REWRITE_CHECK,
              level: flagLevel(reported),
            })),
          ]
        : [],
    ),
  };
}

/** `tulis check <files...>`: checks pages against the house style of prod. */
export async function runCheckCommand(
  input: CommandInput,
  options: CheckCommandOptions,
): Promise<number> {
  const { session, pages } = await startPageChecks(input, {
    files: options.files,
    scope: options.scope,
    base: options.base,
  });
  const results: PageResult[] = [];
  const historyStatuses = new Set<HistoryStatus>();
  for (const read of pages) {
    const { page, historyStatus } = await pageResult(
      await checkReadPage(session, read),
    );
    results.push(page);
    historyStatuses.add(historyStatus);
  }
  const failed = meetsFailLevel(options.failOn, results);
  printReport(
    input,
    {
      run: { ...session.info, notes: runNotes(session, historyStatuses) },
      pages: results,
      failOn: options.failOn,
      failed,
    },
    options.format,
  );
  await recordUsage(input, session.repo, checkEvent(results));
  return failed ? 1 : 0;
}
