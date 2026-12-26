// What happens when the writer dismisses a flag: the dismissal is saved, and
// then the page's flags of that kind are hidden.
import { workspace, type TextDocument } from "vscode";
import type { DismissalToSave, Stopped, Unsure } from "./engine-host.js";
import { tellAboutFile } from "./notices.js";
import { dismissProblem, dismissedMessage } from "./team-text.js";
import type { PageFlag } from "./worker/messages.js";
import type { DismissOutcome } from "./worker/team-messages.js";

export interface DismissalsOptions {
  /** Undefined when Tulis was closed before it could be asked for. */
  readonly save: (
    wanted: DismissalToSave,
  ) => Promise<DismissOutcome | Stopped | Unsure | undefined>;
  /** Returns how many flags it hid. */
  readonly hideKind: (page: TextDocument, check: string) => number;
  readonly tell: (message: string) => void;
}

export interface Dismissals {
  /** Never rejects. */
  dismiss(page: TextDocument, flag: PageFlag): Promise<void>;
}

export function createDismissals(options: DismissalsOptions): Dismissals {
  // The page and check of each save that is running, so that a double click
  // records one dismissal.
  const saving = new Set<string>();

  return {
    async dismiss(page, flag) {
      const check = flag.dismiss;
      if (check === undefined || page.uri.scheme !== "file") return;
      const folder = workspace.getWorkspaceFolder(page.uri);
      if (folder === undefined) return;
      const key = `${page.uri.toString()} ${check}`;
      if (saving.has(key)) return;
      saving.add(key);
      let outcome: Awaited<ReturnType<DismissalsOptions["save"]>>;
      try {
        outcome = await options.save({ folder: folder.uri.fsPath, check });
      } catch {
        outcome = { kind: "failed", problem: "other", errorName: undefined };
      }
      saving.delete(key);
      // Stopping has its own message, shown when it happened.
      if (outcome === undefined || outcome.kind === "stopped") return;
      if (outcome.kind !== "saved") {
        tellAboutFile(dismissProblem(outcome), outcome, options.tell);
        return;
      }
      let hidden = 0;
      try {
        hidden = options.hideKind(page, check);
      } catch {
        // The dismissal is saved all the same, so the writer is told so.
      }
      options.tell(dismissedMessage(hidden, outcome.total, outcome.hiddenFrom));
    },
  };
}
