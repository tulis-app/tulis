// Lists a repo's branches, and saves the one the writer picks as the team's
// main branch. Runs in the worker.
import { listBranches, resolveProdRef, setProdBranch } from "@tulis/pena";
import { SAVES_KEY, type FolderTurns } from "./folder-turns.js";
import type { WorkerSetup } from "./messages.js";
import { failed, failureFor, findRepo } from "./open-folder.js";
import type {
  BranchesOutcome,
  ChooseBranchOutcome,
  ChooseBranchRequest,
} from "./team-messages.js";

type Choice = Pick<ChooseBranchRequest, "folder" | "branch">;

export interface BranchChooser {
  /** Never rejects. Works also while the config names a missing branch. */
  list(folder: string): Promise<BranchesOutcome>;
  /** Never rejects. */
  choose(request: Choice): Promise<ChooseBranchOutcome>;
}

/** Never rejects. */
async function chooseOnce(
  setup: WorkerSetup,
  { folder, branch }: Choice,
): Promise<ChooseBranchOutcome> {
  try {
    const found = await findRepo(setup, folder);
    if (found === undefined) {
      return failed("not-a-repo");
    }
    await resolveProdRef(found.runner, branch);
    const outcome = await setProdBranch(found.root, branch);
    // No reason is sent: it can hold text from the repo.
    return { kind: outcome.status === "refused" ? "refused" : "saved" };
  } catch (error) {
    return failureFor(error);
  }
}

export function createBranchChooser(
  setup: WorkerSetup,
  saves: FolderTurns,
): BranchChooser {
  return {
    async list(folder) {
      try {
        const found = await findRepo(setup, folder);
        if (found === undefined) {
          return failed("not-a-repo");
        }
        const names = await listBranches(found.runner);
        return { kind: "branches", names };
      } catch (error) {
        return failureFor(error);
      }
    },
    choose: (request) => saves.run(SAVES_KEY, () => chooseOnce(setup, request)),
  };
}
