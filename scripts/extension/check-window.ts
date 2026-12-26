// Runs inside the VS Code window the check opens. VS Code calls run().
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { Worker } from "node:worker_threads";
import * as vscode from "vscode";
import {
  APPLIED,
  fixCounts,
  type FixCounts,
  judgeCounted,
  judgeDiscard,
  judgeReview,
  judgeUndo,
  REVIEW_COUNTS,
  REVIEW_PLACES,
  REVIEW_TEXT,
  UNTICKED_FIX,
  DRIFT_TEXT,
  FIX_FLAGS,
  FIX_TEXT,
  inLineEndings,
  judgeActions,
  judgeCache,
  judgeFolders,
  judgeProblems,
  judgeReport,
  judgeTerm,
  judgeWholePage,
  TERM_TEXT,
  judgeFix,
  judgeHovers,
  judgeMoves,
  judgePanel,
  judgeQuiet,
  MOVES,
  tulisHover,
  judgeClean,
  judgeDrift,
  judgeEvidence,
  judgeGivenPage,
  judgeLearned,
  judgeNothingRan,
  judgeSaved,
  judgeValidateBeforeTrust,
  learnedLine,
  PAIR_TEXT,
  parseFlags,
  PAUSED_LINE,
  type Place,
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
  /** A folder in no repo, and a repo with no main branch. */
  readonly notRepo: string;
  readonly noMain: string;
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
 * names of its commands and its view, because the real starter, already running,
 * holds those names. It runs after every other check, so nothing it does can
 * pass for the real start, and what it set up is taken down again.
 */
async function timeStart(): Promise<number> {
  const { extensionUri, packageJSON } = extension() as {
    extensionUri: vscode.Uri;
    packageJSON: unknown;
  };
  const subscriptions: { dispose(): unknown }[] = [];
  const before = performance.now();
  try {
    const starter = await import("tulis:starter");
    starter.activate({
      subscriptions,
      extension: { packageJSON },
      extensionUri,
      // The copy remembers nothing: the real starter holds the workspace's memory.
      workspaceState: {
        get: () => undefined,
        update: () => Promise.resolve(),
      },
    });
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

/** The part of a value with this name, or undefined. */
function partOf(value: unknown, name: string): unknown {
  return typeof value === "object" && value !== null
    ? new Map(Object.entries(value)).get(name)
    : undefined;
}

function itemsOf(value: unknown, name: string): readonly unknown[] {
  const found = partOf(value, name);
  return Array.isArray(found) ? found : [];
}

/** Sends the worker one request and resolves with the outcome of its reply. */
function outcomeOf(
  worker: Worker,
  request: Readonly<Record<string, unknown>> & { id: number },
): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const done = (reply: unknown): void => {
      if (partOf(reply, "id") !== request.id) return;
      worker.off("message", done);
      worker.off("error", reject);
      resolve(partOf(reply, "outcome"));
    };
    worker.on("message", done);
    worker.once("error", reject);
    worker.postMessage(request);
  });
}

function textOf(file: string): string {
  return existsSync(file) ? readFileSync(file, "utf8") : "";
}

function packedWorker(): Worker {
  return new Worker(
    join(
      extension().extensionUri.fsPath,
      "dist",
      "bundle",
      "engine",
      "editor-worker.js",
    ),
    { workerData: { gitPath: undefined } },
  );
}

/** The words flagged for the team's word choice in the text. */
async function termWords(worker: Worker, id: number): Promise<string[]> {
  const { folder } = CHECK_SETTINGS;
  const checked = await outcomeOf(worker, {
    kind: "check",
    id,
    folder,
    file: join(folder, "docs/page-3.md"),
    text: TERM_TEXT,
    count: false,
    whole: true,
  });
  const lines = TERM_TEXT.split("\n");
  return itemsOf(checked, "flags").flatMap((flag) => {
    if (partOf(flag, "term") !== "email") return [];
    const start = partOf(flag, "start");
    const line = lines[Number(partOf(start, "line"))] ?? "";
    return [
      line.slice(
        Number(partOf(start, "character")),
        Number(partOf(partOf(flag, "end"), "character")),
      ),
    ];
  });
}

async function choosesTerm(): Promise<Judgement> {
  const variants = join(CHECK_SETTINGS.folder, ".tulis", "variants.yaml");
  const { folder } = CHECK_SETTINGS;
  const worker = packedWorker();
  try {
    await outcomeOf(worker, { kind: "index", id: 1, folder });
    const oldFile = textOf(variants);
    const before = await termWords(worker, 2);
    const choice = { kind: "choose-term", folder, group: "email" };
    const saved = await outcomeOf(worker, {
      ...choice,
      id: 3,
      word: "e-mail",
    });
    await outcomeOf(worker, { kind: "index", id: 4, folder });
    const chosen = await termWords(worker, 5);
    const takenBack = await outcomeOf(worker, { ...choice, id: 6 });
    const newFile = textOf(variants);
    await outcomeOf(worker, { kind: "index", id: 7, folder });
    const after = await termWords(worker, 8);
    // Answered once the looks for word pairs are over.
    await outcomeOf(worker, { kind: "pairs", id: 9, folder });
    return judgeTerm({
      before,
      chosen,
      after,
      saved,
      takenBack,
      oldFile,
      newFile,
    });
  } finally {
    await worker.terminate();
  }
}

async function saysWhyNot(): Promise<Judgement> {
  const worker = packedWorker();
  try {
    const { notRepo, noMain } = CHECK_SETTINGS;
    return judgeFolders({
      notRepo: await outcomeOf(worker, {
        kind: "index",
        id: 1,
        folder: notRepo,
      }),
      noMain: await outcomeOf(worker, { kind: "index", id: 2, folder: noMain }),
    });
  } finally {
    await worker.terminate();
  }
}

function openSample(name: string): Thenable<vscode.TextDocument> {
  return vscode.workspace.openTextDocument(join(CHECK_SETTINGS.folder, name));
}

async function opensReport(): Promise<Judgement> {
  await closePanel();
  await showPage(await openSample("docs/page-1.md"), vscode.ViewColumn.One);
  const answer: unknown =
    await vscode.commands.executeCommand("tulis.openReport");
  const tabs = vscode.window.tabGroups.all
    .flatMap(({ tabs: group }) => group)
    .filter(({ input }) => input instanceof vscode.TabInputWebview);
  const judged = judgeReport({ answer, tabs: tabs.map(({ label }) => label) });
  await vscode.window.tabGroups.close(tabs);
  return judged;
}

/** A setting of the throwaway profile's own, never the sample repo's. */
function setSetting(name: string, value: boolean | undefined) {
  return vscode.workspace
    .getConfiguration("tulis")
    .update(name, value, vscode.ConfigurationTarget.Global);
}

function lineEndingOf(document: vscode.TextDocument): string {
  return document.eol === vscode.EndOfLine.CRLF ? "\r\n" : "\n";
}

function problemsOf(document: vscode.TextDocument): vscode.Diagnostic[] {
  return vscode.languages
    .getDiagnostics(document.uri)
    .filter(({ source }) => source === "Tulis");
}

// Committed with a habit of its own; the row changes one of its lines.
const CHANGED_PAGE = "docs/changed-page.md";

/** The committed page, open with one line changed and not saved. */
async function openChangedPage(): Promise<vscode.TextDocument> {
  await closePanel();
  const document = await openSample(CHANGED_PAGE);
  const editor = await showPage(document, vscode.ViewColumn.One);
  const line = document
    .getText()
    .split(/\r?\n/)
    .findIndex((text) => text.includes("email"));
  await editor.edit((edit) => {
    edit.replace(document.lineAt(line).range, "Check your e-mail first.");
  });
  return document;
}

async function listsProblems(): Promise<Judgement> {
  const document = await openChangedPage();
  const returned: unknown = await vscode.commands.executeCommand(
    "tulis.validate",
    document.uri,
  );
  const flags = parseFlags(returned);
  await setSetting("showInProblems", true);
  await until(() => problemsOf(document).length > 0, 5000);
  const listed = problemsOf(document).map(({ range, severity }) => ({
    start: range.start,
    end: range.end,
    severity,
  }));
  await setSetting("showInProblems", undefined);
  await until(() => problemsOf(document).length === 0, 5000);
  const after = problemsOf(document).map(({ range, severity }) => ({
    start: range.start,
    end: range.end,
    severity,
  }));
  return judgeProblems({ flags, listed, after });
}

async function flagsWholePage(): Promise<Judgement> {
  const document = await openSample(CHANGED_PAGE);
  await showPage(document, vscode.ViewColumn.One);
  const count = async () =>
    (await validate(document, document.uri)).found?.length;
  const changedOnly = await count();
  await setSetting("checkWholePage", true);
  const whole = await count();
  await setSetting("checkWholePage", undefined);
  await vscode.commands.executeCommand(
    "workbench.action.revertAndCloseActiveEditor",
  );
  return judgeWholePage({ changedOnly, whole });
}

/** What Tulis has saved in the sample repo. */
function savedNames(): string[] {
  const folder = join(CHECK_SETTINGS.folder, ".git", "tulis");
  return existsSync(folder) ? readdirSync(folder).sort() : [];
}

async function clearsAndRebuilds(): Promise<Judgement> {
  await closePanel();
  // A page of the folder that is meant, with nothing on it that asks for more.
  await showPage(await openSample("docs/page-3.md"), vscode.ViewColumn.One);
  const cleared: unknown =
    await vscode.commands.executeCommand("tulis.clearCache");
  const left = savedNames();
  const rebuilt: unknown =
    await vscode.commands.executeCommand("tulis.rebuildIndex");
  return judgeCache({ cleared, rebuilt, left, back: savedNames() });
}

/**
 * Has the packed worker save a dismissal and an answer in the sample repo,
 * and reads the team's files it wrote.
 */
async function savesDecisions(): Promise<Judgement> {
  const { folder } = CHECK_SETTINGS;
  const worker = packedWorker();
  try {
    const file = join(folder, "docs/page-1.md");
    await outcomeOf(worker, { kind: "index", id: 1, folder });
    const checked = await outcomeOf(worker, {
      kind: "check",
      id: 2,
      folder,
      file,
      text: FIX_TEXT,
      count: false,
      whole: false,
    });
    const check = itemsOf(checked, "flags")
      .map((flag) => partOf(flag, "dismiss"))
      .find((found) => typeof found === "string");
    // Only what the worker can read is sent, so that the row can say what
    // was missing.
    const dismissed =
      check === undefined
        ? undefined
        : await outcomeOf(worker, { kind: "dismiss", id: 3, folder, check });
    const found = await outcomeOf(worker, {
      kind: "pairs",
      id: 4,
      folder,
      page: { file, text: PAIR_TEXT },
    });
    const [pair] = itemsOf(found, "pairs");
    const words = itemsOf(pair, "words").filter(
      (word) => typeof word === "string",
    );
    const answered =
      pair === undefined
        ? undefined
        : await outcomeOf(worker, {
            kind: "answer",
            id: 5,
            folder,
            pair: partOf(pair, "id"),
            words,
            answer: "yes",
          });
    const decisions = join(folder, ".tulis", "decisions");
    return judgeSaved({
      check,
      words,
      dismissed,
      answered,
      decisions: existsSync(decisions)
        ? readdirSync(decisions)
            .map((name) => textOf(join(decisions, name)))
            .join("\n")
        : "",
      variants: textOf(join(folder, ".tulis", "variants.yaml")),
    });
  } finally {
    await worker.terminate();
  }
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

async function showPage(
  document: vscode.TextDocument,
  viewColumn: vscode.ViewColumn,
): Promise<vscode.TextEditor> {
  const editor = await vscode.window.showTextDocument(document, {
    viewColumn,
    preview: false,
  });
  // VS Code can answer before it tells extensions which page is active now.
  for (let waited = 0; !isActive(document) && waited < 5000; waited += 50) {
    await sleep(50);
  }
  return editor;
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

/**
 * A page left unsaved could keep the window from closing. The other pages are
 * closed too: VS Code makes one of them active a moment later, which could
 * take that place from a page opened in the meantime.
 */
async function discardDriftPage(): Promise<void> {
  await showPage(await openDriftPage(), vscode.ViewColumn.One);
  await vscode.commands.executeCommand(
    "workbench.action.revertAndCloseActiveEditor",
  );
  await vscode.commands.executeCommand("workbench.action.closeAllEditors");
  const isOpen = (): boolean => vscode.window.visibleTextEditors.length > 0;
  for (let waited = 0; isOpen() && waited < 5000; waited += 50) {
    await sleep(50);
  }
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

// A page of its own, so the fix and undo start from a known one.
const FIX_PAGE = "docs/fix-page.md";

function openFixPage(): Thenable<vscode.TextDocument> {
  return vscode.workspace.openTextDocument(
    join(CHECK_SETTINGS.folder, FIX_PAGE),
  );
}

/** Every hover at a place, from all extensions, as Markdown. */
async function hoversAt(
  document: vscode.TextDocument,
  { line, character }: Place,
): Promise<string[]> {
  const hovers = await vscode.commands.executeCommand<vscode.Hover[]>(
    "vscode.executeHoverProvider",
    document.uri,
    new vscode.Position(line, character),
  );
  return hovers.flatMap(({ contents }) =>
    contents.map((part) => {
      if (typeof part === "string") return part;
      return part instanceof vscode.MarkdownString ? part.value : "";
    }),
  );
}

async function isFlagged(
  document: vscode.TextDocument,
  place: Place,
): Promise<boolean> {
  const hovers = await hoversAt(document, place);
  return hovers.some((markdown) => tulisHover(markdown) !== undefined);
}

function actionsAt(
  document: vscode.TextDocument,
  range: vscode.Range,
): Thenable<(vscode.CodeAction | vscode.Command)[]> {
  return vscode.commands.executeCommand<(vscode.CodeAction | vscode.Command)[]>(
    "vscode.executeCodeActionProvider",
    document.uri,
    range,
  );
}

async function titlesAt(
  document: vscode.TextDocument,
  range: vscode.Range,
): Promise<string[]> {
  const actions = await actionsAt(document, range);
  return actions.map(({ title }) => title);
}

function at({ line, character }: Place): vscode.Range {
  return new vscode.Range(line, character, line, character);
}

function wholePage(document: vscode.TextDocument): vscode.Range {
  return new vscode.Range(0, 0, document.lineCount, 0);
}

/** Types the page and runs Validate on it. */
async function typeFixPage(): Promise<vscode.TextEditor> {
  writeFileSync(join(CHECK_SETTINGS.folder, FIX_PAGE), "");
  await closePanel();
  const document = await openFixPage();
  const editor = await showPage(document, vscode.ViewColumn.One);
  await editor.edit((edit) => {
    edit.insert(new vscode.Position(0, 0), FIX_TEXT);
  });
  await validate(document);
  return editor;
}

/** Asks for the hover over each flag of a page that was just checked. */
async function saysWhatEachFlagIs(): Promise<Judgement> {
  const { document } = await typeFixPage();
  const hovers: string[][] = [];
  for (const { inside } of FIX_FLAGS) {
    hovers.push(await hoversAt(document, inside));
  }
  return judgeHovers(hovers);
}

async function offersQuickFixes(): Promise<Judgement> {
  const document = await openFixPage();
  const onFlags: string[][] = [];
  for (const { inside } of FIX_FLAGS) {
    onFlags.push(await titlesAt(document, at(inside)));
  }
  const onPage = await titlesAt(document, wholePage(document));
  return judgeActions({ onFlags, onPage });
}

async function movesBetweenFlags(): Promise<Judgement> {
  await closePanel();
  const editor = await showPage(await openFixPage(), vscode.ViewColumn.One);
  editor.selection = new vscode.Selection(0, 0, 0, 0);
  const places: Place[] = [];
  for (const [direction] of MOVES) {
    await vscode.commands.executeCommand(`tulis.${direction}Drift`);
    places.push(editor.selection.active);
  }
  return judgeMoves(places);
}

/** A line of a sample page, counted from 1, as it is on disk. */
function sampleLine(
  folder: string,
  name: string,
  line: number,
): string | undefined {
  const file = join(CHECK_SETTINGS.folder, folder, name);
  return existsSync(file)
    ? readFileSync(file, "utf8").split(/\r?\n/)[line - 1]
    : undefined;
}

/** Runs what the hover's link runs, for the flag with a word choice. */
async function showsEvidence(): Promise<Judgement> {
  await closePanel();
  const document = await openFixPage();
  await showPage(document, vscode.ViewColumn.One);
  const answer: unknown = await vscode.commands.executeCommand(
    "tulis.showEvidence",
    document.uri.toString(),
    APPLIED.flag,
  );
  return judgeEvidence(answer, sampleLine);
}

/** Leaves the sidebar closed and the page in focus, as later rows expect. */
async function closeSidebar(): Promise<void> {
  await vscode.commands.executeCommand("workbench.action.closeSidebar");
  await vscode.commands.executeCommand(
    "workbench.action.focusActiveEditorGroup",
  );
}

async function fixesAndUndoes(): Promise<Judgement> {
  await closePanel();
  const document = await openFixPage();
  await showPage(document, vscode.ViewColumn.One);
  const place = FIX_FLAGS[APPLIED.flag]?.inside;
  if (place === undefined) return { ok: false, detail: "No flag to fix." };
  const actions = await actionsAt(document, at(place));
  const action = actions.find(
    (found): found is vscode.CodeAction =>
      found instanceof vscode.CodeAction &&
      found.title === FIX_FLAGS[APPLIED.flag]?.fix,
  );
  if (action?.edit === undefined || action.command === undefined) {
    return { ok: false, detail: "The fix was not offered." };
  }
  // Read before the fix, so that a fix that changes it does not pass.
  const eol = lineEndingOf(document);
  await vscode.workspace.applyEdit(action.edit);
  const args: unknown[] = action.command.arguments ?? [];
  const result: unknown = await vscode.commands.executeCommand(
    action.command.command,
    ...args,
  );
  const fixed = document.getText();
  const flaggedAfterFix = await isFlagged(document, place);
  await vscode.commands.executeCommand("undo");
  const undone = document.getText();
  // The check after an undo waits for a pause, so it takes a moment.
  let flaggedAfterUndo = await isFlagged(document, place);
  for (let waited = 0; !flaggedAfterUndo && waited < 20_000; waited += 200) {
    await sleep(200);
    flaggedAfterUndo = await isFlagged(document, place);
  }
  const rechecked = parseFlags(result)?.length;
  return judgeFix({
    fixed,
    undone,
    eol,
    flaggedAfterFix,
    flaggedAfterUndo,
    rechecked,
  });
}

async function discardFixPage(): Promise<void> {
  await showPage(await openFixPage(), vscode.ViewColumn.One);
  await vscode.commands.executeCommand(
    "workbench.action.revertAndCloseActiveEditor",
  );
}

// A page of its own, so the other rows stay true.
const REVIEW_PAGE = "docs/review-page.md";

/**
 * How VS Code's name for the comparison it opens from its change preview
 * starts; the number of files follows.
 */
const PREVIEW_TAB = "Refactor Preview";

async function until(done: () => boolean, limitMs: number): Promise<boolean> {
  const deadline = Date.now() + limitMs;
  while (!done() && Date.now() < deadline) await sleep(50);
  return done();
}

function previewTabs(): vscode.Tab[] {
  return vscode.window.tabGroups.all
    .flatMap(({ tabs }) => tabs)
    .filter(({ label }) => label.startsWith(PREVIEW_TAB));
}

/**
 * Opens the preview of all fixes and moves to the page's row. VS Code has no
 * event for the preview being ready, and its list commands do nothing before
 * that. Moving to a row opens its comparison, so that tab is the sign.
 */
async function openReview(): Promise<boolean> {
  await vscode.window.tabGroups.close(previewTabs());
  // The preview's list takes the keyboard by itself, which VS Code only
  // hears of when its window has it. Older versions have no such command.
  const listed = await vscode.commands.getCommands(true);
  if (listed.includes("workbench.action.focusWindow")) {
    await vscode.commands.executeCommand("workbench.action.focusWindow");
  }
  await vscode.commands.executeCommand("tulis.reviewAllFixes");
  const deadline = Date.now() + 5000;
  while (previewTabs().length === 0 && Date.now() < deadline) {
    await vscode.commands.executeCommand("list.focusFirst");
    await until(() => previewTabs().length > 0, 200);
  }
  return previewTabs().length > 0;
}

function statsNow(): FixCounts {
  return fixCounts(
    textOf(join(CHECK_SETTINGS.folder, ".git", "tulis", "stats.json")),
  );
}

async function flaggedPlaces(document: vscode.TextDocument): Promise<number> {
  let flagged = 0;
  for (const place of REVIEW_PLACES) {
    if (await isFlagged(document, place)) flagged += 1;
  }
  return flagged;
}

/** The four rows about reviewing all fixes, which build on one another. */
async function checkReview(): Promise<void> {
  const file = join(CHECK_SETTINGS.folder, REVIEW_PAGE);
  let document: vscode.TextDocument | undefined;
  let before: FixCounts | undefined;
  // The page's line ending before any fix.
  let eol = "\n";
  await check("Review all fixes puts in the ticked ones", 20_000, async () => {
    writeFileSync(file, "");
    await closePanel();
    document = await vscode.workspace.openTextDocument(file);
    const editor = await showPage(document, vscode.ViewColumn.One);
    await editor.edit((edit) => {
      edit.insert(new vscode.Position(0, 0), REVIEW_TEXT);
    });
    eol = lineEndingOf(document);
    await validate(document);
    before = statsNow();
    const opened = await openReview();
    if (opened) {
      // Ticking the page's row ticks every fix; then one is unticked.
      await vscode.commands.executeCommand(
        "refactorPreview.toggleCheckedState",
      );
      for (let row = 0; row <= UNTICKED_FIX; row += 1) {
        await vscode.commands.executeCommand("list.focusDown");
      }
      await vscode.commands.executeCommand(
        "refactorPreview.toggleCheckedState",
      );
      await vscode.commands.executeCommand("refactorPreview.apply");
    }
    const page = document;
    const typed = inLineEndings(REVIEW_TEXT, eol);
    await until(() => page.getText() !== typed, 5000);
    return judgeReview(opened, page.getText(), eol);
  });
  await check("One undo takes the reviewed set back", 20_000, async () => {
    const page = document;
    if (page === undefined) return { ok: false, detail: "No page to undo." };
    // The save is counted after the new check, so both are done by then.
    const saved = before?.saved ?? 0;
    await until(() => statsNow().saved > saved && isActive(page), 5000);
    await vscode.commands.executeCommand("undo");
    const restored = page.getText() === inLineEndings(REVIEW_TEXT, eol);
    // The check after an undo waits for a pause, so it takes a moment.
    let flagged = await flaggedPlaces(page);
    for (
      let waited = 0;
      flagged < REVIEW_PLACES.length && waited < 5000;
      waited += 100
    ) {
      await sleep(100);
      flagged = await flaggedPlaces(page);
    }
    return judgeUndo({ restored, flagged });
  });
  await check("Discarding the review changes nothing", 20_000, async () => {
    const page = document;
    if (page === undefined) return { ok: false, detail: "No page to review." };
    await showPage(page, vscode.ViewColumn.One);
    const text = page.getText();
    const opened = await openReview();
    if (opened) {
      await vscode.commands.executeCommand("refactorPreview.discard");
    }
    return judgeDiscard({ opened, unchanged: page.getText() === text });
  });
  await check("Reviewed fixes are counted", 10_000, async () => {
    if (before === undefined) return { ok: false, detail: "Nothing to count." };
    const start = before;
    await until(
      () => statsNow().previews >= start.previews + REVIEW_COUNTS.previews,
      5000,
    );
    return judgeCounted(start, statsNow());
  });
  await vscode.window.tabGroups.close(previewTabs());
  if (document !== undefined) {
    await showPage(document, vscode.ViewColumn.One);
    await vscode.commands.executeCommand(
      "workbench.action.revertAndCloseActiveEditor",
    );
  }
  await closePanel();
}

async function quietBeforeTrust(): Promise<Judgement> {
  // On text with flags to show, so that a check that did run would show them.
  const editor = await typeFixPage();
  const { document } = editor;
  const pageWasActive = isActive(document);
  const hovers: string[] = [];
  for (const { inside } of FIX_FLAGS) {
    hovers.push(...(await hoversAt(document, inside)));
  }
  const titles = await titlesAt(document, wholePage(document));
  editor.selection = new vscode.Selection(2, 0, 2, 0);
  const evidence: unknown = await vscode.commands.executeCommand(
    "tulis.showEvidence",
    document.uri.toString(),
    0,
  );
  await vscode.commands.executeCommand("tulis.nextDrift");
  await vscode.commands.executeCommand("tulis.previousDrift");
  const cursorMoved = !editor.selection.active.isEqual(
    new vscode.Position(2, 0),
  );
  return judgeQuiet({
    pageWasActive,
    hovers,
    titles,
    cursorMoved,
    evidence,
  });
}

/**
 * The panel's page says it is ready only if its script ran, so this shows the
 * page loads under its security rules.
 */
async function checkPanel(): Promise<void> {
  await check("The flag panel opens", 15_000, async () =>
    judgePanel(await vscode.commands.executeCommand("tulis.showFlags")),
  );
  await closeSidebar();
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
  await check("MDX pages are recognised", 20_000, async () => {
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
    await check(
      "No hover, fix or moves before trust",
      20_000,
      quietBeforeTrust,
    );
    await checkPanel();
    await discardFixPage().catch(() => undefined);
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
    await check("Hover says what each flag is", 60_000, saysWhatEachFlagIs);
    // These read the page as checked, so the row that changes it comes last.
    await check(
      "Quick fixes are offered where there is a fix",
      30_000,
      offersQuickFixes,
    );
    await check(
      "Next and previous move between flags",
      30_000,
      movesBetweenFlags,
    );
    await check("Evidence shows examples from the docs", 60_000, showsEvidence);
    await closeSidebar();
    await check("A fix is checked again, and undone", 60_000, fixesAndUndoes);
    // A page that can't be closed must not stop the rows that follow.
    await checkReview().catch(() => undefined);
    await checkPanel();
    await discardFixPage().catch(() => undefined);
    // These two write into the repo, so never in an untrusted one.
    await check("Dismissals and answers are saved", 60_000, savesDecisions);
    await check("A chosen term turns the flag round", 90_000, choosesTerm);
    await check("A folder that can't be checked says why", 30_000, saysWhyNot);
    await check("The report page opens and answers", 60_000, opensReport);
    await check(
      "The Problems panel lists the flags when asked",
      60_000,
      listsProblems,
    );
    await check("The whole page is flagged when asked", 60_000, flagsWholePage);
    await check("The cache is cleared and rebuilt", 90_000, clearsAndRebuilds);
    await check("Engine indexes the sample pages", 60_000, engineIndexes);
  }
  await check("Starts within 200 ms", 10_000, async () => {
    const ms = await timeStart();
    return { ok: ms <= START_LIMIT_MS, detail: `${ms.toFixed(1)} ms` };
  });
  save(true);
}
