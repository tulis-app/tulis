// Runs inside the VS Code window the check opens. VS Code calls run().
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { Worker } from "node:worker_threads";
import * as vscode from "vscode";
import {
  DRIFT_TEXT,
  judgeClean,
  judgeDrift,
  judgeGivenPage,
  judgeLearned,
  judgeNothingRan,
  judgeValidateBeforeTrust,
  learnedLine,
  parseFlags,
  PAUSED_LINE,
  START_LIMIT_MS,
  type Judgement,
  type Row,
  type Trust,
  type Validation,
  type WindowCheckName,
} from "./check-parts.ts";
import { waitForTulisLog } from "./check-run.ts";

export interface WindowSettings {
  readonly resultFile: string;
  readonly workerFile: string;
  readonly folder: string;
  readonly pages: number;
  readonly userData: string;
  readonly trust: Trust;
}

/** Filled in when the check packs this file. */
declare const CHECK_SETTINGS: WindowSettings;

const checks: Row[] = [];

function save(done: boolean): void {
  writeFileSync(
    CHECK_SETTINGS.resultFile,
    JSON.stringify({
      done,
      vscode: vscode.version,
      node: process.versions.node,
      trusted: vscode.workspace.isTrusted,
      checks,
    }),
  );
}

/** Records the result of one check. A throw or a hang is a failure. */
async function check(
  name: WindowCheckName,
  limitMs: number,
  run: () => Promise<Judgement>,
): Promise<void> {
  const timer = new AbortController();
  try {
    const result = await Promise.race([
      run(),
      sleep(limitMs, undefined, { signal: timer.signal }).then(() => ({
        ok: false,
        detail: `No answer after ${String(limitMs)} ms.`,
      })),
    ]);
    checks.push({ name, ...result });
  } catch (error) {
    checks.push({ name, ok: false, detail: String(error) });
  } finally {
    timer.abort();
  }
  save(false);
}

function extension(): vscode.Extension<unknown> {
  const found = vscode.extensions.getExtension("tulis-app.tulis");
  if (found === undefined) throw new Error("VS Code does not list it.");
  return found;
}

function isActive(document: vscode.TextDocument): boolean {
  return vscode.window.activeTextEditor?.document === document;
}

async function openPage(name: string): Promise<vscode.TextDocument> {
  const document = await vscode.workspace.openTextDocument(
    join(CHECK_SETTINGS.folder, name),
  );
  await vscode.window.showTextDocument(document);
  return document;
}

/**
 * Times loading the starter and calling activate(): from just before the
 * import until activate() returns. VS Code's own startup and the wait for a
 * page to open are not counted, and neither is the engine, which the starter
 * does not load. The file was written moments ago, so the system may have it
 * in memory: a first start of the day can be slower.
 *
 * What is timed is a copy of the built extension.js that differs only in the
 * names of its commands, because the real starter, already running, holds
 * those names. It runs after every other check, so nothing it does can pass for the
 * real start, and what it set up is taken down again.
 */
async function timeStart(): Promise<number> {
  const { packageJSON } = extension() as { packageJSON: unknown };
  const subscriptions: { dispose(): unknown }[] = [];
  const before = performance.now();
  try {
    const starter = await import("tulis:starter");
    starter.activate({ subscriptions, extension: { packageJSON } });
    return performance.now() - before;
  } finally {
    // All but the log channel: VS Code shares channels by name, and closing
    // one can break another of the same name.
    for (const subscription of subscriptions) {
      if (!("appendLine" in subscription)) subscription.dispose();
    }
  }
}

function indexInWorker(): Promise<number> {
  return new Promise((resolve, reject) => {
    const worker = new Worker(CHECK_SETTINGS.workerFile, {
      workerData: CHECK_SETTINGS.folder,
    });
    worker.once("message", (pages: unknown) => {
      if (typeof pages === "number") resolve(pages);
      else reject(new Error("The worker sent no page count."));
    });
    worker.once("error", reject);
    worker.once("exit", (code) => {
      reject(new Error(`The worker stopped with code ${String(code)}.`));
    });
  });
}

async function nothingRan(): Promise<Judgement> {
  // Long enough for indexing, had it started, to have left its folder behind.
  await sleep(3000);
  const log = await waitForTulisLog(
    CHECK_SETTINGS.userData,
    (text) => text.includes(PAUSED_LINE),
    10_000,
  );
  return judgeNothingRan({
    trusted: vscode.workspace.isTrusted,
    hasIndexFolder: existsSync(join(CHECK_SETTINGS.folder, ".git", "tulis")),
    log,
  });
}

async function learnsFromPages(): Promise<Judgement> {
  const { userData, pages } = CHECK_SETTINGS;
  const log = await waitForTulisLog(
    userData,
    (text) => learnedLine(text, pages) !== undefined,
    60_000,
  );
  return judgeLearned(log, pages);
}

async function engineIndexes(): Promise<Judgement> {
  const pages = await indexInWorker();
  return {
    ok: pages === CHECK_SETTINGS.pages,
    detail: `${String(pages)} of ${String(CHECK_SETTINGS.pages)} pages`,
  };
}

// Not one of the committed sample pages.
const DRIFT_PAGE = "docs/new-page.md";

function showPage(
  document: vscode.TextDocument,
  viewColumn: vscode.ViewColumn,
): Thenable<vscode.TextEditor> {
  return vscode.window.showTextDocument(document, {
    viewColumn,
    preview: false,
  });
}

function openDriftPage(): Thenable<vscode.TextDocument> {
  return vscode.workspace.openTextDocument(
    join(CHECK_SETTINGS.folder, DRIFT_PAGE),
  );
}

/** Runs Validate and reads the page's words under each flag it returns. */
async function validate(
  document: vscode.TextDocument,
  ...args: unknown[]
): Promise<Validation> {
  const before = performance.now();
  const result: unknown = await vscode.commands.executeCommand(
    "tulis.validate",
    ...args,
  );
  const ms = performance.now() - before;
  const found = parseFlags(result)?.map(({ level, start, end }) => ({
    level,
    words: document.getText(
      new vscode.Range(start.line, start.character, end.line, end.character),
    ),
  }));
  return { found, ms };
}

/**
 * Show Log leaves the cursor in the Output panel, where the log counts as the
 * active page. Closing the panel gives the pages that place back.
 */
function closePanel(): Thenable<unknown> {
  return vscode.commands.executeCommand("workbench.action.closePanel");
}

/** Types into a page that is empty on disk, and checks it unsaved. */
async function findsTheDrift(): Promise<Judgement> {
  const file = join(CHECK_SETTINGS.folder, DRIFT_PAGE);
  writeFileSync(file, "");
  await closePanel();
  const document = await openDriftPage();
  const editor = await showPage(document, vscode.ViewColumn.One);
  const typed = await editor.edit((edit) => {
    edit.insert(new vscode.Position(0, 0), DRIFT_TEXT);
  });
  if (!typed) return { ok: false, detail: "The text could not be typed." };
  const pageWasActive = isActive(document);
  const first = await validate(document);
  const second = await validate(document);
  const savedText = readFileSync(file, "utf8");
  return judgeDrift({ pageWasActive, first, second, savedText });
}

/** As the button above a page does: it hands over that page's address. */
async function checksTheGivenPage(): Promise<Judgement> {
  const drift = await openDriftPage();
  await showPage(drift, vscode.ViewColumn.One);
  const other = await vscode.workspace.openTextDocument(
    join(CHECK_SETTINGS.folder, "docs/page-3.md"),
  );
  await showPage(other, vscode.ViewColumn.Two);
  const anotherWasActive = isActive(other);
  const validation = await validate(drift, drift.uri);
  return judgeGivenPage({ anotherWasActive, validation });
}

async function leavesOtherPagesAlone(): Promise<Judgement> {
  // A page that writes "e-mail" on the main branch already.
  const document = await openPage("docs/page-1.md");
  const pageWasActive = isActive(document);
  return judgeClean({ pageWasActive, validation: await validate(document) });
}

/** A page left unsaved could keep the window from closing. */
async function discardDriftPage(): Promise<void> {
  await showPage(await openDriftPage(), vscode.ViewColumn.One);
  await vscode.commands.executeCommand(
    "workbench.action.revertAndCloseActiveEditor",
  );
}

async function validateDoesNothing(): Promise<Judgement> {
  // On a page, so that a check that did run would have something to answer.
  await closePanel();
  const pageWasActive = isActive(await openPage("docs/page-1.md"));
  const result: unknown =
    await vscode.commands.executeCommand("tulis.validate");
  // Long enough for a line from the worker, had it run, to reach the log.
  await sleep(2000);
  const log = await waitForTulisLog(
    CHECK_SETTINGS.userData,
    (text) => text.includes(PAUSED_LINE),
    10_000,
  );
  return judgeValidateBeforeTrust({
    pageWasActive,
    result,
    hasIndexFolder: existsSync(join(CHECK_SETTINGS.folder, ".git", "tulis")),
    log,
  });
}

export async function run(): Promise<void> {
  save(false);
  await check("Extension is found", 5000, () => {
    const { id } = extension();
    return Promise.resolve({ ok: true, detail: id });
  });
  await check("Not started before a page opens", 5000, async () => {
    // Long enough for a start that needs no page to have happened.
    await sleep(1000);
    const { isActive } = extension();
    return { ok: !isActive, detail: isActive ? "It had already started." : "" };
  });
  await check("Starts when a Markdown page opens", 15_000, async () => {
    await openPage("docs/page-1.md");
    const tulis = extension();
    for (let waited = 0; !tulis.isActive && waited < 10_000; waited += 100) {
      await sleep(100);
    }
    if (!tulis.isActive) {
      return { ok: false, detail: "Still not started after 10 s." };
    }
    // VS Code also calls an extension active when starting it threw, so look
    // for what a good start leaves behind.
    const listed = await vscode.commands.getCommands(true);
    const ok = listed.includes("tulis.showLog");
    return { ok, detail: ok ? "" : "Starting it failed." };
  });
  await check("Show Log command runs", 5000, async () => {
    const listed = await vscode.commands.getCommands(true);
    if (!listed.includes("tulis.showLog")) {
      return { ok: false, detail: "VS Code does not know the command." };
    }
    await vscode.commands.executeCommand("tulis.showLog");
    return { ok: true, detail: "" };
  });
  await check("MDX pages are recognised", 5000, async () => {
    const { languageId } = await openPage("docs/guide.mdx");
    return { ok: languageId === "mdx", detail: `language: ${languageId}` };
  });
  if (CHECK_SETTINGS.trust === "untrusted") {
    await check("Nothing runs before trust", 20_000, nothingRan);
    await check(
      "Validate does nothing before trust",
      20_000,
      validateDoesNothing,
    );
  } else {
    // More than the wait inside, so its own answer is the one reported.
    await check("Learns from the sample pages", 65_000, learnsFromPages);
    await check("Validate finds the drift", 60_000, findsTheDrift);
    await check(
      "Validate checks the page it is given",
      30_000,
      checksTheGivenPage,
    );
    await check(
      "Validate leaves other pages alone",
      30_000,
      leavesOtherPagesAlone,
    );
    // It was never made when the first of these rows failed early.
    await discardDriftPage().catch(() => undefined);
    // Writes the engine's index into the repo, so never in an untrusted one.
    await check("Engine indexes the sample pages", 60_000, engineIndexes);
  }
  await check("Starts within 200 ms", 10_000, async () => {
    const ms = await timeStart();
    return { ok: ms <= START_LIMIT_MS, detail: `${ms.toFixed(1)} ms` };
  });
  save(true);
}
