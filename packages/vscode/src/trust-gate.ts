// Holds everything back until VS Code says the folder is trusted.
import {
  StatusBarAlignment,
  window,
  workspace,
  type ExtensionContext,
  type LogOutputChannel,
} from "vscode";
import { PAUSED_LINE } from "./log-text.js";

/**
 * Calls `start` once: now if the folder is trusted, else when trust is given.
 * Until then only a status bar item is shown.
 */
export function startWhenTrusted(
  subscriptions: ExtensionContext["subscriptions"],
  log: Pick<LogOutputChannel, "info">,
  start: () => void,
): void {
  if (workspace.isTrusted) {
    start();
    return;
  }
  const item = window.createStatusBarItem(StatusBarAlignment.Left);
  item.name = "Tulis";
  item.text = "Tulis is paused until you trust this folder";
  item.tooltip = "Click to choose whether you trust this folder";
  item.command = "workbench.trust.manage";
  item.show();
  let started = false;
  const listener = workspace.onDidGrantWorkspaceTrust(() => {
    if (started) return;
    started = true;
    item.dispose();
    start();
  });
  subscriptions.push(item, listener);
  log.info(PAUSED_LINE);
}
