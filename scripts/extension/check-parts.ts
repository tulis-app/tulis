// The parts of the VS Code check that need no VS Code: finding the program,
// preparing how to start it, and judging what came back.
import { dirname, join, posix, win32 } from "node:path";

export const START_LIMIT_MS = 200;

/** The check opens one window per kind of folder. */
export type Trust = "untrusted" | "trusted";

export const WINDOW_HEADINGS: Readonly<Record<Trust, string>> = {
  untrusted: "Untrusted folder",
  trusted: "Trusted folder",
};

/**
 * Every check each window must report, in the order shown. The start is timed
 * last: that runs a second copy of the starter, which must not be the one
 * whose log lines and files the earlier checks look at.
 */
export const WINDOW_CHECKS = {
  untrusted: [
    "Extension is found",
    "Not started before a page opens",
    "Starts when a Markdown page opens",
    "Show Log command runs",
    "MDX pages are recognised",
    "Nothing runs before trust",
    "Validate does nothing before trust",
    "Starts within 200 ms",
  ],
  trusted: [
    "Extension is found",
    "Not started before a page opens",
    "Starts when a Markdown page opens",
    "Show Log command runs",
    "MDX pages are recognised",
    "Learns from the sample pages",
    "Validate finds the drift",
    "Validate checks the page it is given",
    "Validate leaves other pages alone",
    "Engine indexes the sample pages",
    "Starts within 200 ms",
  ],
} as const;

export type WindowCheckName = (typeof WINDOW_CHECKS)[Trust][number];

/** What Tulis logs when it holds back in a folder that isn't trusted. */
export const PAUSED_LINE = "Paused until you trust this folder.";

export interface Row {
  readonly name: string;
  readonly ok: boolean;
  readonly detail: string;
}

export interface WindowReport {
  /** False when the window stopped before the last check. */
  readonly done: boolean;
  readonly vscode: string;
  readonly node: string;
  readonly trusted: boolean;
  readonly checks: readonly Row[];
}

export interface FindOptions {
  readonly platform: NodeJS.Platform;
  readonly env: NodeJS.ProcessEnv;
  readonly exists: (path: string) => boolean;
}

function usualPlaces({ platform, env }: FindOptions): string[] {
  if (platform === "darwin") {
    const folder = "/Applications/Visual Studio Code.app/Contents/MacOS";
    return [posix.join(folder, "Code"), posix.join(folder, "Electron")];
  }
  if (platform === "win32") {
    const places: string[] = [];
    const local = env["LOCALAPPDATA"];
    if (local !== undefined) {
      places.push(
        win32.join(local, "Programs", "Microsoft VS Code", "Code.exe"),
      );
    }
    for (const root of [env["ProgramFiles"], env["ProgramFiles(x86)"]]) {
      if (root !== undefined) {
        places.push(win32.join(root, "Microsoft VS Code", "Code.exe"));
      }
    }
    return places;
  }
  // The program itself, not the `code` shell script that starts it.
  return [
    "/usr/share/code/code",
    "/usr/lib/code/code",
    "/opt/visual-studio-code/code",
    "/snap/code/current/usr/share/code/code",
  ];
}

/** TULIS_VSCODE when set (and only that), else the usual places. */
export function findVsCode(options: FindOptions): string | undefined {
  const chosen = options.env["TULIS_VSCODE"];
  const places =
    chosen === undefined || chosen === "" ? usualPlaces(options) : [chosen];
  return places.find((place) => options.exists(place));
}

export interface LaunchPaths {
  readonly extension: string;
  readonly tests: string;
  readonly userData: string;
  readonly extensions: string;
  readonly sharedData: string;
  readonly agentPlugins: string;
  readonly folder: string;
  readonly trust: Trust;
}

export function launchArgs(paths: LaunchPaths): string[] {
  return [
    `--extensionDevelopmentPath=${paths.extension}`,
    `--extensionTestsPath=${paths.tests}`,
    `--user-data-dir=${paths.userData}`,
    `--extensions-dir=${paths.extensions}`,
    // Newer VS Code versions also keep data outside the two folders above.
    `--shared-data-dir=${paths.sharedData}`,
    `--agent-plugins-dir=${paths.agentPlugins}`,
    // Keeps the throwaway window away from the system's password store.
    "--use-inmemory-secretstorage",
    "--disable-updates",
    "--skip-welcome",
    "--skip-release-notes",
    // VS Code then reports every folder as trusted.
    ...(paths.trust === "trusted" ? ["--disable-workspace-trust"] : []),
    // Always an absolute path, so it can't be read as an option.
    paths.folder,
  ];
}

/** Variables that would make the new VS Code act like the one running this. */
export function cleanEnv(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  return Object.fromEntries(
    Object.entries(env).filter(
      ([name]) => !/^(VSCODE_|ELECTRON_RUN_AS_NODE$)/i.test(name),
    ),
  );
}

/**
 * The environment for the new VS Code. Without the portable folder it keeps
 * some files, argv.json among them, in the person's own home folder, and
 * rewrites them to match the throwaway settings. Its built-in assistant has a
 * folder of its own in the home folder too.
 */
export function launchEnv(
  env: NodeJS.ProcessEnv,
  temp: string,
): NodeJS.ProcessEnv {
  return {
    ...cleanEnv(env),
    VSCODE_PORTABLE: temp,
    COPILOT_HOME: join(temp, "copilot"),
  };
}

/** Where a VS Code program keeps the facts about its own build. */
export function productFile(
  program: string,
  platform: NodeJS.Platform,
): string {
  const folder = dirname(program);
  return platform === "darwin"
    ? join(folder, "..", "Resources", "app", "product.json")
    : join(folder, "resources", "app", "product.json");
}

/**
 * True when VS Code is certain to use the portable folder. It drops that
 * folder when its product.json has a "target", as installed Windows builds
 * do. No Windows build has been tried, so none is started there.
 */
export function canKeepApart(
  platform: NodeJS.Platform,
  product: string | undefined,
): boolean {
  if (platform === "win32" || product === undefined) return false;
  let value: unknown;
  try {
    value = JSON.parse(product);
  } catch {
    return false;
  }
  return (
    typeof value === "object" &&
    value !== null &&
    "dataFolderName" in value &&
    !("target" in value)
  );
}

export const PROFILE_SETTINGS = {
  "telemetry.telemetryLevel": "off",
  "update.mode": "none",
  "update.showReleaseNotes": false,
  "workbench.enableExperiments": false,
  "extensions.autoUpdate": false,
  "extensions.autoCheckUpdates": false,
  // This check needs nothing from the built-in assistant.
  "chat.disableAIFeatures": true,
} as const;

/** One printable line: no line breaks or control characters, not too long. */
export function oneLine(text: string, maxLength = 200): string {
  const flat = text.replace(/[\p{Cc}\p{Cf}\u2028\u2029]+/gu, " ").trim();
  return flat.length > maxLength ? `${flat.slice(0, maxLength - 3)}...` : flat;
}

// Each entry of VS Code's log starts with its time and level.
const LOG_ENTRY = /^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d\.\d+ \[(\w+)\]/;

/** False when the log is empty or in a form this check can't judge. */
export function hasLogEntries(log: string): boolean {
  return log.split(/\r?\n/).some((line) => LOG_ENTRY.test(line));
}

/**
 * The errors in an extension host log that name Tulis. `ignore` holds temp
 * folders whose own names must not count as naming it.
 */
export function findLogErrors(
  log: string,
  ignore: readonly string[],
): string[] {
  const entries: { level: string; lines: string[] }[] = [];
  for (const line of log.split(/\r?\n/)) {
    const level = LOG_ENTRY.exec(line)?.[1];
    if (level !== undefined) entries.push({ level, lines: [line] });
    else entries.at(-1)?.lines.push(line);
  }
  const found: string[] = [];
  for (const { level, lines } of entries) {
    if (level !== "error") continue;
    let text = lines.join(" ");
    for (const folder of ignore) text = text.replaceAll(folder, "");
    if (/tulis/i.test(text)) found.push(oneLine(lines.join(" ")));
  }
  return found;
}

function isRow(value: unknown): value is Row {
  return (
    typeof value === "object" &&
    value !== null &&
    "name" in value &&
    typeof value.name === "string" &&
    "ok" in value &&
    typeof value.ok === "boolean" &&
    "detail" in value &&
    typeof value.detail === "string"
  );
}

/** The window's result file, or undefined when it isn't a whole, sound one. */
export function parseReport(text: string): WindowReport | undefined {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return undefined;
  }
  if (
    typeof value !== "object" ||
    value === null ||
    !("done" in value) ||
    typeof value.done !== "boolean" ||
    !("vscode" in value) ||
    typeof value.vscode !== "string" ||
    !("node" in value) ||
    typeof value.node !== "string" ||
    !("trusted" in value) ||
    typeof value.trusted !== "boolean" ||
    !("checks" in value) ||
    !Array.isArray(value.checks) ||
    !value.checks.every(isRow)
  ) {
    return undefined;
  }
  const { done, vscode, node, trusted, checks } = value;
  return { done, vscode, node, trusted, checks };
}

/** Every command the starter registers. */
export const COMMANDS = ["tulis.showLog", "tulis.validate"] as const;

/**
 * The built starter with other names for its commands. VS Code refuses a name
 * that is taken, and the real starter holds them while the copy is timed.
 */
export function renameCommands(starter: string): string {
  let renamed = starter;
  for (const command of COMMANDS) {
    const parts = renamed.split(`"${command}"`);
    if (parts.length < 2) {
      throw new Error(`The command ${command} is not in the starter.`);
    }
    renamed = parts.join(`"${command}Timed"`);
  }
  return renamed;
}

/** One row for every expected check: anything not reported has failed. */
export function windowRows(
  report: WindowReport | undefined,
  trust: Trust,
): Row[] {
  const rows = WINDOW_CHECKS[trust].map((name): Row => {
    const found = report?.checks.filter((check) => check.name === name) ?? [];
    const [first] = found;
    if (first === undefined) {
      return { name, ok: false, detail: "No result from the window." };
    }
    return { ...first, ok: found.every((check) => check.ok) };
  });
  const asExpected = report?.trusted === (trust === "trusted");
  rows.push({
    name: `VS Code says the folder is ${trust}`,
    ok: asExpected,
    detail: asExpected ? "" : "It said otherwise, or said nothing.",
  });
  // The order matters: timing the start too early would let the timed copy do
  // what the real one is checked for.
  const inOrder =
    report?.checks.map((check) => check.name).join("\n") ===
    WINDOW_CHECKS[trust].join("\n");
  const finished = report?.done === true && inOrder;
  rows.push({
    name: "Window finished its checks",
    ok: finished,
    detail: finished
      ? ""
      : "The result is missing or incomplete, or out of order.",
  });
  return rows;
}

export function renderTable(rows: readonly Row[]): string {
  const width = Math.max(0, ...rows.map((row) => row.name.length));
  return rows
    .map((row) =>
      `${row.name.padEnd(width)}  ${row.ok ? "pass" : "FAIL"}  ${oneLine(row.detail)}`.trimEnd(),
    )
    .join("\n");
}

export function exitCodeFor(rows: readonly Row[]): 0 | 1 {
  return rows.length > 0 && rows.every((row) => row.ok) ? 0 : 1;
}

export interface Judgement {
  readonly ok: boolean;
  readonly detail: string;
}

/** Tulis's line saying it learned from this many docs, if the log has it. */
export function learnedLine(log: string, docs: number): string | undefined {
  // Up to the end of the line: a folder's name comes first, and could hold
  // these words itself.
  const wanted = new RegExp(
    `: learned from ${String(docs)} docs in \\d+\\.\\d s\\.$`,
  );
  return log.split(/\r?\n/).find((line) => wanted.test(line));
}

export function judgeLearned(log: string | undefined, docs: number): Judgement {
  if (log === undefined) return { ok: false, detail: NO_LOG };
  const line = learnedLine(log, docs);
  if (line !== undefined) return { ok: true, detail: oneLine(line) };
  const last = log.trimEnd().split(/\r?\n/).at(-1) ?? "";
  return { ok: false, detail: oneLine(`The log ends: ${last}`) };
}

export interface UntrustedFacts {
  readonly trusted: boolean;
  /** Whether the sample repo has the folder the engine saves its index in. */
  readonly hasIndexFolder: boolean;
  /** Tulis's own log, or undefined when there is none to read. */
  readonly log: string | undefined;
}

export function judgeNothingRan(facts: UntrustedFacts): Judgement {
  const { trusted, hasIndexFolder, log } = facts;
  const wrong: string[] = [];
  if (trusted) wrong.push("The folder is trusted.");
  if (hasIndexFolder) wrong.push("The repo has a .git/tulis folder.");
  if (log === undefined) {
    wrong.push(NO_LOG);
  } else {
    if (!log.includes(PAUSED_LINE)) wrong.push("The log has no paused line.");
    if (log.includes("learned from")) wrong.push("Tulis learned from docs.");
  }
  return { ok: wrong.length === 0, detail: wrong.join(" ") };
}

const NO_LOG = "Tulis's log was not found, or can't be read.";
const NOT_ACTIVE = "The page to check was not the active one.";

/**
 * Typed into a new page of the sample repo. Its pages write headings in
 * sentence case, and most of them write "email".
 */
export const DRIFT_TEXT =
  "# Invite Your Team\n\n## Before you begin\n\nCheck your e-mail first.\n";

export interface FoundFlag {
  readonly level: string;
  /** The page's text under the flag. */
  readonly words: string;
}

/** What Validate should find in the typed page, in page order. */
export const DRIFT_FLAGS: readonly FoundFlag[] = [
  { level: "strong", words: "Invite Your Team" },
  { level: "hint", words: "e-mail" },
];

export interface Place {
  readonly line: number;
  readonly character: number;
}

export interface ReturnedFlag {
  readonly level: string;
  readonly start: Place;
  readonly end: Place;
}

function isPlace(value: unknown): value is Place {
  return (
    typeof value === "object" &&
    value !== null &&
    "line" in value &&
    typeof value.line === "number" &&
    "character" in value &&
    typeof value.character === "number"
  );
}

function isFlag(value: unknown): value is ReturnedFlag {
  return (
    typeof value === "object" &&
    value !== null &&
    "level" in value &&
    typeof value.level === "string" &&
    "start" in value &&
    isPlace(value.start) &&
    "end" in value &&
    isPlace(value.end)
  );
}

/** The flags Validate returned, or undefined when it returned no such list. */
export function parseFlags(value: unknown): ReturnedFlag[] | undefined {
  return Array.isArray(value) && value.every(isFlag) ? value : undefined;
}

/** One run of the Validate command. */
export interface Validation {
  /** Undefined when nothing was checked. */
  readonly found: readonly FoundFlag[] | undefined;
  readonly ms: number;
}

function sayFound(found: readonly FoundFlag[] | undefined): string {
  if (found === undefined) return "nothing checked";
  if (found.length === 0) return "no flags";
  return found.map(({ level, words }) => `${level} "${words}"`).join(", ");
}

function isDrift(found: readonly FoundFlag[] | undefined): boolean {
  return sayFound(found) === sayFound(DRIFT_FLAGS);
}

function took({ ms }: Validation): string {
  return `${ms.toFixed(0)} ms`;
}

export interface DriftFacts {
  /** Whether the typed page was the active one. */
  readonly pageWasActive: boolean;
  readonly first: Validation;
  readonly second: Validation;
  /** What the page's file holds on disk. */
  readonly savedText: string;
}

export function judgeDrift(facts: DriftFacts): Judgement {
  const { pageWasActive, first, second, savedText } = facts;
  const wrong: string[] = [];
  if (!pageWasActive) wrong.push("The typed page was not the active one.");
  if (DRIFT_FLAGS.some(({ words }) => savedText.includes(words))) {
    wrong.push("The file on disk holds the typed text.");
  }
  if (!isDrift(first.found)) wrong.push(`First: ${sayFound(first.found)}.`);
  if (!isDrift(second.found)) wrong.push(`Second: ${sayFound(second.found)}.`);
  if (wrong.length > 0) return { ok: false, detail: wrong.join(" ") };
  return {
    ok: true,
    detail: `2 flags (1 strong, 1 hint), first Validate ${took(first)}, second ${took(second)}`,
  };
}

export interface GivenPageFacts {
  /** Whether another page than the one handed to Validate was active. */
  readonly anotherWasActive: boolean;
  readonly validation: Validation;
}

export function judgeGivenPage(facts: GivenPageFacts): Judgement {
  const { anotherWasActive, validation } = facts;
  if (!anotherWasActive) {
    return { ok: false, detail: "The other page was not the active one." };
  }
  if (!isDrift(validation.found)) {
    return { ok: false, detail: `Found: ${sayFound(validation.found)}.` };
  }
  return { ok: true, detail: `2 flags, ${took(validation)}` };
}

export interface CleanFacts {
  /** Whether the page to leave alone was the active one. */
  readonly pageWasActive: boolean;
  readonly validation: Validation;
}

/** For a page that is exactly as it is on the main branch. */
export function judgeClean(facts: CleanFacts): Judgement {
  const { pageWasActive, validation } = facts;
  // Another page could have no flags for a reason of its own.
  if (!pageWasActive) return { ok: false, detail: NOT_ACTIVE };
  const ok = validation.found?.length === 0;
  const said = sayFound(validation.found);
  return {
    ok,
    detail: ok ? `${said}, ${took(validation)}` : `Found: ${said}.`,
  };
}

export interface BeforeTrustFacts {
  /** Whether a page that can be checked was the active one. */
  readonly pageWasActive: boolean;
  /** What the command returned. */
  readonly result: unknown;
  readonly hasIndexFolder: boolean;
  /** Tulis's own log, or undefined when there is none to read. */
  readonly log: string | undefined;
}

// Lines that only come after the background worker has been asked for work.
const WORKER_LINE = /learned from|couldn't|background worker/;

export function judgeValidateBeforeTrust(facts: BeforeTrustFacts): Judgement {
  const { pageWasActive, result, hasIndexFolder, log } = facts;
  const wrong: string[] = [];
  if (!pageWasActive) wrong.push(NOT_ACTIVE);
  if (result !== undefined) wrong.push("Validate returned a result.");
  if (hasIndexFolder) wrong.push("The repo has a .git/tulis folder.");
  if (log === undefined) wrong.push(NO_LOG);
  else if (WORKER_LINE.test(log)) wrong.push("The log shows the worker ran.");
  return { ok: wrong.length === 0, detail: wrong.join(" ") };
}
