import {
  buildIndex,
  describeCommitAge,
  readCommitDate,
  runHistoryPass,
  updatePendingGroups,
} from "@tulis/pena";
import { openRepo } from "../repo-context.js";
import {
  historyFailedValue,
  historyReadValue,
  historySkippedValue,
  indexSummaryLines,
  pendingFailedMessage,
} from "../messages.js";
import { recordUsage } from "../record-usage.js";
import { createProgress, showHistoryStatus } from "../progress.js";
import { styleFor } from "../style.js";
import { printLines, writeLines, type CommandInput } from "./command-input.js";
import { warningLines } from "./index-notes.js";

/** `tulis index`: rebuilds the index and prints what it read on stdout. */
export async function runIndexCommand(input: CommandInput): Promise<number> {
  const { io, now, startedAt } = input;
  const repo = await openRepo(io);
  writeLines(io, repo.notes);

  const progress = createProgress(io.stderr);
  let index;
  try {
    index = await buildIndex({
      runner: repo.runner,
      config: repo.config,
      groups: repo.groups,
      refresh: "full",
      onProgress: (p) => {
        progress.report(p);
      },
    });
  } finally {
    progress.done();
  }

  const committedAt = await readCommitDate(repo.runner, index.prod.commit);
  const elapsedMs = performance.now() - startedAt;
  const style = styleFor(io.stdout, io.env);

  // The index is saved, so a history problem is a note, never a failure.
  const clearStatus = showHistoryStatus(io.stderr);
  let edits;
  try {
    const result = await runHistoryPass({
      runner: repo.runner,
      config: repo.config,
      groups: repo.groups,
      prodCommit: index.prod.commit,
    });
    edits =
      result.kind === "skipped"
        ? historySkippedValue(result.reason, style)
        : historyReadValue(result);
  } catch (error) {
    edits = historyFailedValue(error);
  }
  clearStatus();

  printLines(
    io,
    indexSummaryLines(
      {
        prod: index.prod,
        prodAge: describeCommitAge(committedAt, now()),
        stats: index.stats,
        docs: index.docs,
        elapsedMs,
        edits,
      },
      style,
    ),
  );
  const warnings = warningLines(index, repo.config);
  if (warnings.length > 0) writeLines(io, ["", ...warnings]);

  // Suggested word groups come last and never change the exit code. They are
  // saved quietly: a writer only hears about a problem.
  try {
    await updatePendingGroups({
      runner: repo.runner,
      config: repo.config,
      groups: repo.groups,
      rejected: repo.rejected,
      templates: index.templates,
    });
  } catch (error) {
    writeLines(io, [pendingFailedMessage(error)]);
  }
  await recordUsage(input, repo, {
    kind: "index",
    elapsedMs,
    docs: index.stats.docs,
  });
  return 0;
}
