// What happens when the writer presses Choose Branch: the repo's branches are
// listed, and the one picked is saved as the main branch.
import { window, type QuickPickItem, type TextDocument } from "vscode";
import type { BranchToChoose, Stopped, Unsure } from "./engine-host.js";
import { FAILED } from "./failure-notice.js";
import { tell, tellAboutFile } from "./notices.js";
import { branchSaved, chooseProblem } from "./team-text.js";
import {
  BRANCH_QUESTION,
  branchLabel,
  failedMessage,
} from "./validate-text.js";
import type {
  BranchesOutcome,
  ChooseBranchOutcome,
} from "./worker/team-messages.js";

export interface BranchChooserOptions {
  /** Undefined when Tulis was closed before it could be asked for. */
  readonly list: (
    folder: string,
  ) => Promise<BranchesOutcome | Stopped | undefined>;
  readonly save: (
    wanted: BranchToChoose,
  ) => Promise<ChooseBranchOutcome | Stopped | Unsure | undefined>;
  readonly relearn: (folder: string) => void;
  /** Checks the page again, as the writer's own Validate. */
  readonly validate: (page: TextDocument) => void;
}

/** Never rejects. */
export type ChooseBranch = (
  folder: string,
  page: TextDocument | undefined,
) => Promise<void>;

interface BranchItem extends QuickPickItem {
  readonly branch: string;
}

export function createBranchChooser(
  options: BranchChooserOptions,
): ChooseBranch {
  /** The folders with a choice under way, so there is one at a time. */
  const choosing = new Set<string>();

  async function choose(
    folder: string,
    page: TextDocument | undefined,
  ): Promise<void> {
    const listed = await options.list(folder).catch(() => FAILED);
    // Stopping has its own message, shown when it happened.
    if (listed === undefined || listed.kind === "stopped") return;
    if (listed.kind === "failed") {
      tellAboutFile(failedMessage(listed), listed);
      return;
    }
    if (listed.names.length === 0) {
      tell(failedMessage({ problem: "no-branches" }));
      return;
    }
    const items: BranchItem[] = listed.names.map((branch) => ({
      label: branchLabel(branch),
      branch,
    }));
    const picked = await window.showQuickPick(items, {
      title: BRANCH_QUESTION,
    });
    if (picked === undefined) return;
    const { branch } = picked;
    const outcome = await options.save({ folder, branch }).catch(() => FAILED);
    if (outcome === undefined || outcome.kind === "stopped") return;
    if (outcome.kind !== "saved") {
      tellAboutFile(chooseProblem(outcome), outcome);
      return;
    }
    tell(branchSaved(branch));
    // Learning is asked for first, so the check waits for it.
    options.relearn(folder);
    if (page !== undefined) options.validate(page);
  }

  return async (folder, page) => {
    if (choosing.has(folder)) return;
    choosing.add(folder);
    try {
      await choose(folder, page);
    } catch {
      // Nothing is shown: an error could hold words from the repo.
    } finally {
      choosing.delete(folder);
    }
  };
}
