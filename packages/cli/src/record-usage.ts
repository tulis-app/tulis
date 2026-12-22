import { findCacheLocation, recordStats, type StatsEvent } from "@tulis/pena";
import type { CommandInput } from "./commands/command-input.js";
import { localDay } from "./local-day.js";
import type { RepoContext } from "./repo-context.js";

/** Adds one event to the local stats. Prints nothing and never throws. */
export async function recordUsage(
  input: CommandInput,
  repo: RepoContext,
  event: StatsEvent,
): Promise<void> {
  try {
    await recordStats({
      location: await findCacheLocation(repo.runner),
      seeds: repo.seeds,
      day: localDay(input.now()),
      event,
    });
  } catch {
    // Stats are a side note: a problem with them must never change what a
    // command prints or its exit code.
  }
}
