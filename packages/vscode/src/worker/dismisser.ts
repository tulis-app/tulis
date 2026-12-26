// Records a dismissal for the writer. Runs in the worker.
import {
  DISMISSALS_TO_HIDE,
  chosenTermFor,
  dismissCheck,
  loadDecisions,
  localDay,
  sumDismissals,
} from "@tulis/pena";
import { recordCount } from "./fix-counter.js";
import { SAVES_KEY, type FolderTurns } from "./folder-turns.js";
import type { WorkerSetup } from "./messages.js";
import { failed, failureFor, openFolder } from "./open-folder.js";
import type { DismissOutcome, DismissRequest } from "./team-messages.js";

type Dismissal = Pick<DismissRequest, "folder" | "check">;

export interface Dismisser {
  /** Never rejects. */
  dismiss(request: Dismissal): Promise<DismissOutcome>;
}

/**
 * Never rejects. At least 1, because a dismissal was just saved: a total that
 * can't be read must not make the save look failed.
 */
async function teamTotal(root: string, check: string): Promise<number> {
  try {
    const { writers } = await loadDecisions(root);
    return Math.max(1, sumDismissals(writers).get(check) ?? 0);
  } catch {
    return 1;
  }
}

/** Never rejects. */
async function dismissOnce(
  setup: WorkerSetup,
  turns: FolderTurns,
  { folder, check }: Dismissal,
): Promise<DismissOutcome> {
  try {
    const opened = await openFolder(setup, folder);
    if (opened === undefined) {
      return failed("not-a-repo");
    }
    const { repo, seeds } = opened;
    // A dismissal never hides a chosen term, so don't record one.
    if (chosenTermFor(check, repo.groups) !== undefined) {
      return { kind: "team-choice" };
    }
    const outcome = await dismissCheck(
      repo.root,
      repo.runner,
      check,
      localDay(new Date()),
    );
    if (outcome.kind !== "saved") {
      // No reason or file name is sent: both can hold text from the repo.
      return { kind: outcome.kind };
    }
    const total = await teamTotal(repo.root, check);
    // Stats are counted in the folder's turn, like a check's, but the answer
    // does not wait: a turn can be long while the folder is learned.
    void turns.run(folder, () =>
      recordCount(repo.runner, seeds, { kind: "dismiss", check }),
    );
    return { kind: "saved", total, hiddenFrom: DISMISSALS_TO_HIDE };
  } catch (error) {
    return failureFor(error);
  }
}

export function createDismisser(
  setup: WorkerSetup,
  saves: FolderTurns,
  turns: FolderTurns,
): Dismisser {
  return {
    dismiss: (request) =>
      saves.run(SAVES_KEY, () => dismissOnce(setup, turns, request)),
  };
}
