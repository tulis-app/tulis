// Counts things in the writer's local stats. Runs in the worker.
import {
  findCacheLocation,
  localDay,
  recordStats,
  type PageCheckRepo,
  type VariantGroup,
} from "@tulis/pena";
import type { CountEvent, CountRequest } from "./count-messages.js";
import type { FolderTurns } from "./folder-turns.js";
import type { WorkerSetup } from "./messages.js";
import { openFolder } from "./open-folder.js";

type StatsEvent = Parameters<typeof recordStats>[0]["event"];

/** Never rejects: a problem with the stats must change nothing else. */
export async function recordCount(
  runner: PageCheckRepo["runner"],
  seeds: readonly VariantGroup[],
  event: StatsEvent,
): Promise<void> {
  try {
    await recordStats({
      location: await findCacheLocation(runner),
      seeds,
      day: localDay(new Date()),
      event,
    });
  } catch {
    // Stats are a side note.
  }
}

function toStatsEvent(event: CountEvent): StatsEvent {
  if (event.kind === "preview") {
    return { kind: "fix-preview" };
  }
  const fixedByCheck = new Map<string, number>();
  for (const check of event.checks) {
    fixedByCheck.set(check, (fixedByCheck.get(check) ?? 0) + 1);
  }
  return { kind: "fix-saved", fixedByCheck };
}

/** Never rejects. */
async function countOnce(
  setup: WorkerSetup,
  { folder, event }: Pick<CountRequest, "folder" | "event">,
): Promise<void> {
  try {
    const opened = await openFolder(setup, folder);
    if (opened !== undefined) {
      const { repo, seeds } = opened;
      await recordCount(repo.runner, seeds, toStatsEvent(event));
    }
  } catch {
    // A folder that can't be opened has no stats to count in.
  }
}

export interface FixCounter {
  /** Never rejects. Done in the folder's turn. */
  count(request: Pick<CountRequest, "folder" | "event">): Promise<void>;
}

export function createFixCounter(
  setup: WorkerSetup,
  turns: FolderTurns,
): FixCounter {
  return {
    async count(request) {
      try {
        await turns.run(request.folder, () => countOnce(setup, request));
      } catch {
        // A count that is lost must change nothing else.
      }
    },
  };
}
