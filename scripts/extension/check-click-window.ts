// Runs inside the VS Code window that is clicked in. VS Code calls run(). It
// sets the page up, then only says what the page holds until told to stop.
import { existsSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import * as vscode from "vscode";
import { CLICK_PAGE, CLICK_TEXT, type ClickState } from "./check-parts.ts";

export interface ClickSettings {
  /** The sample repo. */
  readonly folder: string;
  /** Its first appearance says that the window is ready to be clicked. */
  readonly stateFile: string;
  readonly stopFile: string;
  /** How long to wait for the stop file before ending anyway. */
  readonly limitMs: number;
}

/** Filled in when the check packs this file. */
declare const CHECK_SETTINGS: ClickSettings;

/** The file is put in place whole, so that nothing reads half of it. */
function save(document: vscode.TextDocument): void {
  const editor = vscode.window.visibleTextEditors.find(
    (shown) => shown.document === document,
  );
  const state: ClickState = {
    vscode: vscode.version,
    line: editor?.selection.active.line ?? -1,
    text: document.getText(),
  };
  const next = `${CHECK_SETTINGS.stateFile}.new`;
  writeFileSync(next, JSON.stringify(state));
  renameSync(next, CHECK_SETTINGS.stateFile);
}

export async function run(): Promise<void> {
  const { folder, stopFile, limitMs } = CHECK_SETTINGS;
  const file = join(folder, CLICK_PAGE);
  writeFileSync(file, CLICK_TEXT);
  const document = await vscode.workspace.openTextDocument(file);
  await vscode.window.showTextDocument(document);
  // Newer versions open a second side bar late, which moves the buttons.
  await vscode.commands.executeCommand("workbench.action.closeAuxiliaryBar");
  const deadline = Date.now() + limitMs;
  while (!existsSync(stopFile) && Date.now() < deadline) {
    save(document);
    await sleep(100);
  }
  await vscode.window.showTextDocument(document);
  await vscode.commands.executeCommand(
    "workbench.action.revertAndCloseActiveEditor",
  );
}
