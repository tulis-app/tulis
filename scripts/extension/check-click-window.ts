// Runs inside the VS Code window that is clicked in. VS Code calls run(). It
// sets the page up, then only says what the page holds until told to stop.
import { existsSync, renameSync, writeFileSync } from "node:fs";
import { EOL } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import * as vscode from "vscode";
import {
  CLICK_PAGE,
  CLICK_TEXT,
  inLineEndings,
  type ClickState,
} from "./check-parts.ts";

export interface ClickSettings {
  /** The sample repo. */
  readonly folder: string;
  /** Its first appearance says that the window is ready to be clicked. */
  readonly stateFile: string;
  readonly stopFile: string;
  /** How long to wait for the stop file before ending anyway. */
  readonly limitMs: number;
  /** How long to wait for git to list the page. Default GIT_WAIT_MS. */
  readonly gitWaitMs?: number;
}

/** Filled in when the check packs this file. */
declare const CHECK_SETTINGS: ClickSettings;

export const GIT_WAIT_MS = 15_000;
const GIT_LOOK_MS = 100;

/** A part of a value from another extension, or undefined. */
function member(value: unknown, name: string): unknown {
  return typeof value === "object" && value !== null && name in value
    ? Reflect.get(value, name)
    : undefined;
}

/** What VS Code's git extension gives others; undefined when it has nothing. */
async function gitApi(): Promise<unknown> {
  const extension = vscode.extensions.getExtension<unknown>("vscode.git");
  if (extension === undefined) return undefined;
  const exported: unknown = extension.isActive
    ? extension.exports
    : await extension.activate();
  const getApi = member(exported, "getAPI");
  // Throws when git is switched off.
  return typeof getApi === "function"
    ? Reflect.apply(getApi, exported, [1])
    : undefined;
}

/** A file's address as one text. Windows ignores the case of names. */
function addressOf(uri: unknown): string {
  const address = String(uri);
  return process.platform === "win32" ? address.toLowerCase() : address;
}

/** Whether git has `page` among its changes, or can't be asked about it. */
function gitListing(
  api: unknown,
  page: vscode.Uri,
): "listed" | "not-yet" | "cannot-tell" {
  const repositories = member(api, "repositories");
  if (!Array.isArray(repositories)) return "cannot-tell";
  const wanted = addressOf(page);
  const open: unknown[] = repositories;
  for (const repository of open) {
    const state = member(repository, "state");
    const lists = ["workingTreeChanges", "untrackedChanges"]
      .map((name) => member(state, name))
      .filter((list) => Array.isArray(list));
    if (lists.length === 0) return "cannot-tell";
    const changes: unknown[] = lists.flat();
    if (changes.some((one) => addressOf(member(one, "uri")) === wanted)) {
      return "listed";
    }
  }
  // The repository may not be open yet.
  return "not-yet";
}

/**
 * Waits until git lists the new page: VS Code then adds a button above it,
 * which moves the others. Never rejects, and gives up after `limitMs`.
 */
async function untilGitLists(page: vscode.Uri, limitMs: number): Promise<void> {
  const over = new AbortController();
  const { signal } = over;
  const ended = new Promise<void>((resolve) => {
    signal.addEventListener("abort", () => {
      resolve();
    });
  });
  const timer = setTimeout(() => {
    over.abort();
  }, limitMs);
  const listed = async (): Promise<void> => {
    const api = await gitApi();
    while (!signal.aborted && gitListing(api, page) === "not-yet") {
      await sleep(GIT_LOOK_MS, undefined, { signal });
    }
  };
  try {
    await Promise.race([listed(), ended]);
  } catch {
    // Without git there is no button to wait for, and each click looks again.
  } finally {
    clearTimeout(timer);
    over.abort();
  }
}

// Windows refuses to rename over a file while something reads it.
const HELD_CODES: readonly unknown[] = ["EPERM", "EACCES", "EBUSY"];
const RENAME_TRIES = 5;
const RENAME_WAIT_MS = 20;

function isHeld(error: unknown): boolean {
  return (
    process.platform === "win32" &&
    error instanceof Error &&
    "code" in error &&
    HELD_CODES.includes(error.code)
  );
}

/**
 * Renames `from` over `to`. On Windows, a `to` that stays held is left as it
 * is, for the next round to replace.
 */
async function replace(from: string, to: string): Promise<void> {
  for (let tries = 0; tries < RENAME_TRIES; tries += 1) {
    try {
      renameSync(from, to);
      return;
    } catch (error) {
      if (!isHeld(error)) throw error;
    }
    await sleep(RENAME_WAIT_MS);
  }
}

/** The file is put in place whole, so that nothing reads half of it. */
async function save(document: vscode.TextDocument): Promise<void> {
  const editor = vscode.window.visibleTextEditors.find(
    (shown) => shown.document === document,
  );
  const state: ClickState = {
    vscode: vscode.version,
    line: editor?.selection.active.line ?? -1,
    text: document.getText(),
    eol: document.eol === vscode.EndOfLine.CRLF ? "\r\n" : "\n",
  };
  const next = `${CHECK_SETTINGS.stateFile}.new`;
  writeFileSync(next, JSON.stringify(state));
  await replace(next, CHECK_SETTINGS.stateFile);
}

export async function run(): Promise<void> {
  const { folder, stopFile, limitMs } = CHECK_SETTINGS;
  const file = join(folder, CLICK_PAGE);
  // VS Code keeps a page's line endings, so this is what a writer here has.
  writeFileSync(file, inLineEndings(CLICK_TEXT, EOL));
  const document = await vscode.workspace.openTextDocument(file);
  await vscode.window.showTextDocument(document);
  // Newer versions open a second side bar late, which moves the buttons.
  await vscode.commands.executeCommand("workbench.action.closeAuxiliaryBar");
  // The first state file says that the window can be clicked.
  await untilGitLists(document.uri, CHECK_SETTINGS.gitWaitMs ?? GIT_WAIT_MS);
  const deadline = Date.now() + limitMs;
  while (!existsSync(stopFile) && Date.now() < deadline) {
    await save(document);
    await sleep(100);
  }
  await vscode.window.showTextDocument(document);
  await vscode.commands.executeCommand(
    "workbench.action.revertAndCloseActiveEditor",
  );
}
