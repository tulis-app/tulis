// The notice for work that could not be done in a folder, with the button that
// helps when there is one.
import { basename } from "node:path";
import { workspace, type LogOutputChannel } from "vscode";
import { offer, tellAboutFile } from "./notices.js";
import { CHOOSE_BRANCH, SHOW_LOG } from "./validate-text.js";
import type { Failed } from "./worker/messages.js";

/** For work that could not even be asked for. */
export const FAILED: Failed = {
  kind: "failed",
  problem: "other",
  errorName: undefined,
};

/** A folder's name in VS Code, for a log line. */
export function folderNameAt(path: string): string {
  const open = workspace.workspaceFolders?.find(
    ({ uri }) => uri.fsPath === path,
  );
  return open?.name ?? basename(path);
}

export function tellFailure(
  message: string,
  failed: Failed,
  actions: {
    readonly log: Pick<LogOutputChannel, "show">;
    readonly chooseBranch: () => unknown;
  },
): void {
  if (failed.problem === "other") {
    offer(message, SHOW_LOG, () => {
      actions.log.show();
    });
  } else if (failed.problem === "no-prod-branch") {
    offer(message, CHOOSE_BRANCH, actions.chooseBranch);
  } else {
    tellAboutFile(message, failed);
  }
}
