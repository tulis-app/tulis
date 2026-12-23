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
import { printJson } from "../json-output.js";
import { recordUsage } from "../record-usage.js";
import { createProgress, showHistoryStatus } from "../progress.js";
import { styleFor } from "../style.js";
import { printLines, writeLines, type CommandInput } from "./command-input.js";
import {
  indexJsonFields,
  type HistoryOutcome,
  type PendingOutcome,
} from "./index-json.js";
import { warningLines } from "./index-notes.js";

/**
 * `tulis index`: rebuilds the index and prints what it read on stdout. With
 * `--format json` it prints one object at the end, notes and warnings included.
 */
export async function runIndexCommand(input: CommandInput): Promise<number> {
  const { io, now, startedAt } = input;
  const repo = await openRepo(io);
  // In JSON mode warnings are collected, so a run that stops early still has them.
  if (input.json) input.collected.push(...repo.notes);
  else writeLines(io, repo.notes);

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
  let history: HistoryOutcome;
  try {
    history = await runHistoryPass({
      runner: repo.runner,
      config: repo.config,
      groups: repo.groups,
      prodCommit: index.prod.commit,
    });
  } catch (error) {
    history = { kind: "failed", message: historyFailedValue(error).text };
  }
  clearStatus();

  const warnings = warningLines(index, repo.config);
  if (input.json) input.collected.push(...warnings);
  else {
    const edits =
      history.kind === "failed"
        ? { text: history.message }
        : history.kind === "skipped"
          ? historySkippedValue(history.reason, style)
          : historyReadValue(history);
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
    if (warnings.length > 0) writeLines(io, ["", ...warnings]);
  }

  // Suggested word groups come last and never change the exit code. They are
  // saved quietly: a writer only hears about a problem.
  let pending: PendingOutcome;
  try {
    pending = {
      kind: "saved",
      pending: await updatePendingGroups({
        runner: repo.runner,
        config: repo.config,
        groups: repo.groups,
        rejected: repo.rejected,
        templates: index.templates,
      }),
    };
  } catch (error) {
    pending = { kind: "failed", message: pendingFailedMessage(error) };
    if (input.json) input.collected.push(pending.message);
    else writeLines(io, [pending.message]);
  }
  if (input.json) {
    printJson(
      input,
      input.collected,
      indexJsonFields({ index, commitDate: committedAt, history, pending }),
    );
  }
  await recordUsage(input, repo, {
    kind: "index",
    elapsedMs,
    docs: index.stats.docs,
  });
  return 0;
}
