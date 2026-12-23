import {
  buildIndex,
  createHouseStyleReport,
  describeCommitAge,
  renderReportJson,
  renderReportMarkdown,
  type HouseStyleReport,
} from "@tulis/pena";
import { reportSummaryMessage } from "../messages.js";
import { createProgress } from "../progress.js";
import { openRepo } from "../repo-context.js";
import { styleFor } from "../style.js";
import { readCliVersion } from "../version.js";
import { breakLogCommands, inGitHubActions } from "../workflow-log.js";
import { writeLines, type CommandInput } from "./command-input.js";
import { warningLines } from "./index-notes.js";
import { renderReportText } from "./report-text.js";

export type ReportFormat = "text" | "markdown" | "json";

/** The text with exactly one line break at the end. */
function endWithOneNewline(text: string): string {
  let end = text.length;
  while (end > 0 && text.charAt(end - 1) === "\n") {
    end--;
  }
  return `${text.slice(0, end)}\n`;
}

function renderReport(
  input: CommandInput,
  report: HouseStyleReport,
  format: ReportFormat,
): string {
  const { io, now } = input;
  switch (format) {
    case "json":
      return renderReportJson(report, { tulisVersion: readCliVersion() });
    case "markdown":
      return renderReportMarkdown(report, { now: now() });
    case "text": {
      const style = styleFor(io.stdout, io.env);
      const text = renderReportText(report, { now: now(), style });
      // A chosen term starts its line, so it must not read as a command.
      return inGitHubActions(io.env) ? breakLogCommands(text) : text;
    }
  }
}

/** `tulis report`: prints the report on stdout and the run's news on stderr. */
export async function runReportCommand(
  input: CommandInput,
  format: ReportFormat,
): Promise<number> {
  const { io, now } = input;
  const repo = await openRepo(io);
  writeLines(io, repo.notes);

  const progress = createProgress(io.stderr);
  let index;
  try {
    index = await buildIndex({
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

  const report = await createHouseStyleReport({
    runner: repo.runner,
    groups: repo.groups,
    index,
    config: repo.config,
  });
  io.stdout.write(endWithOneNewline(renderReport(input, report, format)));
  writeLines(io, warningLines(index, repo.config));
  // Someone saving the document to a file still sees what happened.
  if (format !== "text") {
    const prodAge = describeCommitAge(report.prod.committedAt, now());
    writeLines(io, [reportSummaryMessage({ report, prodAge })]);
  }
  return 0;
}
