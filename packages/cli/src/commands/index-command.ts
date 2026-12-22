import {
  buildIndex,
  describeCommitAge,
  readCommitDate,
  runHistoryPass,
  updatePendingGroups,
} from "@tulis/pena";
import { openRepo } from "../repo-context.js";
import {
  cacheRebuiltMessage,
  historyFailedMessage,
  historyReadMessage,
  historySkippedMessage,
  indexSummaryMessage,
  pendingFailedMessage,
  prunedMessage,
} from "../messages.js";
import { recordUsage } from "../record-usage.js";
import { createProgress, showHistoryStatus } from "../progress.js";
import { writeLines, type CommandInput } from "./command-input.js";
import { warningLines } from "./index-notes.js";

/** `tulis index`: rebuilds the index and prints one summary line on stdout. */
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
  const summary = indexSummaryMessage({
    prod: index.prod,
    prodAge: describeCommitAge(committedAt, now()),
    stats: index.stats,
    elapsedMs,
  });

  writeLines(io, [
    ...warningLines(index, repo.config),
    index.cacheRebuilt ? cacheRebuiltMessage() : undefined,
    index.pruned === undefined ? undefined : prunedMessage(index.pruned),
  ]);
  io.stdout.write(`${summary}\n`);

  // The index is saved, so a history problem is a note, never a failure.
  const clearStatus = showHistoryStatus(io.stderr);
  const historyStartedAt = performance.now();
  try {
    const result = await runHistoryPass({
      runner: repo.runner,
      config: repo.config,
      groups: repo.groups,
      prodCommit: index.prod.commit,
    });
    clearStatus();
    if (result.kind === "skipped") {
      writeLines(io, [historySkippedMessage(result.reason)]);
    } else {
      const historyMs = performance.now() - historyStartedAt;
      io.stdout.write(`${historyReadMessage(result, historyMs)}\n`);
    }
  } catch (error) {
    clearStatus();
    writeLines(io, [historyFailedMessage(error)]);
  }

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
