/**
 * The output of `tulis check --format github`: one workflow command per flag,
 * which GitHub shows as a note on the pull request, then a plain summary line.
 * The wording lives in `github-messages.ts`.
 */
import { TEMPLATE_REWRITE_CHECK } from "@tulis/pena";
import {
  githubCheckMessage,
  githubRewriteMessage,
  githubSummaryMessage,
  githubTitleMessage,
} from "../github-messages.js";
import { notCheckedMessages } from "../messages.js";
import { breakLogCommands } from "../workflow-log.js";
import { checkReportWarningLines, countReport } from "./check-output.js";
import {
  flagLevel,
  type CheckReport,
  type ReportedFlag,
} from "./check-result.js";

/** How many notes of each kind GitHub is sure to show on a pull request. */
const NOTES_SHOWN_PER_KIND = 10;

/** Escapes the message of a workflow command. "%" goes first. */
function escapeData(text: string): string {
  return text
    .replaceAll("%", "%25")
    .replaceAll("\r", "%0D")
    .replaceAll("\n", "%0A");
}

/** Escapes a property of a workflow command, where ":" and "," also count. */
function escapeProperty(text: string): string {
  return escapeData(text).replaceAll(":", "%3A").replaceAll(",", "%2C");
}

function checkIdOf(reported: ReportedFlag): string {
  return reported.kind === "rewrite"
    ? TEMPLATE_REWRITE_CHECK
    : reported.flag.observation.dimension;
}

function messageOf(reported: ReportedFlag): string {
  if (reported.kind === "rewrite") {
    const { rewrite, match } = reported.rewrite;
    return githubRewriteMessage(rewrite, match.docs);
  }
  const { observation, winner, verdict } = reported.flag;
  return githubCheckMessage(
    observation.dimension,
    observation.value,
    winner,
    verdict,
  );
}

function annotation(
  file: string,
  reported: ReportedFlag,
  safe: (text: string) => string,
): string {
  const { start, end } = reported.range;
  const oneLine = start.line === end.line;
  const properties = [
    // The true path, so that GitHub can find the file: only escaped.
    `file=${escapeProperty(file)}`,
    `line=${String(start.line)}`,
    // GitHub rejects columns on a note that spans lines.
    ...(oneLine ? [`col=${String(start.column)}`] : []),
    `endLine=${String(end.line)}`,
    ...(oneLine ? [`endColumn=${String(end.column)}`] : []),
    `title=${escapeProperty(safe(githubTitleMessage(checkIdOf(reported))))}`,
  ];
  const command = flagLevel(reported) === "strong" ? "warning" : "notice";
  return `::${command} ${properties.join(",")}::${escapeData(safe(messageOf(reported)))}`;
}

/**
 * stdout for --format github: the strong flags of every page, then the hints,
 * then the summary. In GitHub Actions, text inside a note can't hold another
 * command.
 */
export function renderCheckGithub(
  report: CheckReport,
  options: { readonly inActions: boolean },
): string {
  const safe = options.inActions ? breakLogCommands : (text: string) => text;
  const flags = report.pages.flatMap(({ file, result }) =>
    result.kind === "checked"
      ? result.flags.map((reported) => ({ file, reported }))
      : [],
  );
  const strong = flags.filter((f) => flagLevel(f.reported) === "strong");
  const hints = flags.filter((f) => flagLevel(f.reported) === "hint");
  const { checked, places, notChecked } = countReport(report);
  const summary = githubSummaryMessage(
    checked,
    places,
    notChecked,
    strong.length > NOTES_SHOWN_PER_KIND || hints.length > NOTES_SHOWN_PER_KIND,
  );
  const notes = [...strong, ...hints].map(({ file, reported }) =>
    annotation(file, reported, safe),
  );
  return `${[...notes, summary].join("\n")}\n`;
}

/** The plain lines for stderr: the warnings, then why pages weren't checked. */
export function githubStderrLines(report: CheckReport): string[] {
  return [
    ...checkReportWarningLines(report),
    ...report.pages.flatMap(({ file, result }) =>
      result.kind === "not-checked"
        ? notCheckedMessages(file, result.reason)
        : [],
    ),
  ];
}
