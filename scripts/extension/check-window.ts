// Runs inside the VS Code window the check opens. VS Code calls run().
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { Worker } from "node:worker_threads";
import * as vscode from "vscode";
import {
  START_LIMIT_MS,
  type Row,
  type WindowCheckName,
} from "./check-parts.ts";

export interface WindowSettings {
  readonly resultFile: string;
  readonly workerFile: string;
  readonly folder: string;
  readonly pages: number;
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
  run: () => Promise<{ ok: boolean; detail: string }>,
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

async function openPage(name: string): Promise<vscode.TextDocument> {
  const document = await vscode.workspace.openTextDocument(
    join(CHECK_SETTINGS.folder, name),
  );
  await vscode.window.showTextDocument(document);
  return document;
}

/**
 * Times loading the starter and calling activate(): from just before the
 * import of the built extension.js until activate() returns. VS Code's own
 * startup and the wait for a page to open are not counted, and neither is the
 * engine, which the starter does not load. The file was built moments ago, so
 * the system may have it in memory: a first start of the day can be slower.
 * This is a second,
 * separate copy of the module, undone afterwards, so the real start that
 * follows is left alone.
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
    // The command must go, or the real start can't register it. The log
    // channel stays: VS Code shares it by name, and closing it here would
    // close the real one too.
    for (const subscription of subscriptions) {
      if (!("show" in subscription)) subscription.dispose();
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
  await check("Starts within 200 ms", 10_000, async () => {
    const ms = await timeStart();
    return { ok: ms <= START_LIMIT_MS, detail: `${ms.toFixed(1)} ms` };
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
  await check("Engine indexes the sample pages", 60_000, async () => {
    const pages = await indexInWorker();
    return {
      ok: pages === CHECK_SETTINGS.pages,
      detail: `${String(pages)} of ${String(CHECK_SETTINGS.pages)} pages`,
    };
  });
  save(true);
}
