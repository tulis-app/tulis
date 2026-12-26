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
    "No hover, fix or moves before trust",
    "The flag panel opens",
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
    "Hover says what each flag is",
    "Quick fixes are offered where there is a fix",
    "Next and previous move between flags",
    "Evidence shows examples from the docs",
    "A fix is checked again, and undone",
    "Review all fixes puts in the ticked ones",
    "One undo takes the reviewed set back",
    "Discarding the review changes nothing",
    "Reviewed fixes are counted",
    "The flag panel opens",
    "Dismissals and answers are saved",
    "A chosen term turns the flag round",
    "A folder that can't be checked says why",
    "The report page opens and answers",
    "The Problems panel lists the flags when asked",
    "The whole page is flagged when asked",
    "The cache is cleared and rebuilt",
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
  /**
   * Has VS Code take DevTools commands on file descriptor 3 and answer on 4.
   * Nothing listens on the network.
   */
  readonly pipe?: boolean;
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
    ...(paths.pipe === true ? ["--remote-debugging-pipe"] : []),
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

// A Windows build may keep its files in a folder named after the first ten
// characters of its commit.
const BUILD_FOLDER = /^[0-9a-f]{10}$/i;

export interface FindProductFileOptions {
  readonly program: string;
  readonly platform: NodeJS.Platform;
  /** The names of the folders directly inside a folder. */
  readonly foldersIn: (folder: string) => readonly string[];
  readonly exists: (path: string) => boolean;
}

/**
 * Where a VS Code program keeps the facts about its own build. Undefined on
 * Windows when there is no such file, or more than one to choose from.
 */
export function findProductFile(
  options: FindProductFileOptions,
): string | undefined {
  const { program, platform, foldersIn, exists } = options;
  if (platform !== "win32") {
    const folder = dirname(program);
    return platform === "darwin"
      ? join(folder, "..", "Resources", "app", "product.json")
      : join(folder, "resources", "app", "product.json");
  }
  const folder = win32.dirname(program);
  const builds = foldersIn(folder).filter((name) => BUILD_FOLDER.test(name));
  const found = ["", ...builds]
    .map((build) =>
      win32.join(folder, build, "resources", "app", "product.json"),
    )
    .filter(exists);
  return found.length === 1 ? found[0] : undefined;
}

/**
 * True when VS Code is certain to use the portable folder. It drops that
 * folder when its product.json has a "target", as installed builds do. On
 * Windows it still writes to the home folder, so there it is only started on
 * GitHub's own machines, which are thrown away afterwards. GITHUB_ACTIONS alone
 * does not say that: a person's own computer can run GitHub's jobs too.
 */
export function canKeepApart(
  platform: NodeJS.Platform,
  product: string | undefined,
  env: NodeJS.ProcessEnv,
): boolean {
  const thrownAway =
    env["GITHUB_ACTIONS"] === "true" &&
    env["RUNNER_ENVIRONMENT"] === "github-hosted";
  if (platform === "win32" && !thrownAway) return false;
  if (product === undefined) return false;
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

export interface StopCommand {
  readonly file: string;
  readonly args: readonly string[];
}

/**
 * How to stop a program on Windows, with all it started. The engine has the
 * same rule for git, but does not export it, and its public names are for the
 * product only.
 */
export function windowsStopCommand(
  pid: number,
  env: NodeJS.ProcessEnv,
): StopCommand {
  const key = Object.keys(env).find(
    (name) => name.toLowerCase() === "systemroot",
  );
  const value = key === undefined ? undefined : env[key];
  const root =
    value !== undefined && win32.isAbsolute(value) ? value : "C:\\Windows";
  return {
    file: win32.join(root, "System32", "taskkill.exe"),
    args: ["/PID", String(pid), "/T", "/F"],
  };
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
export const COMMANDS = [
  "tulis.showLog",
  "tulis.validate",
  "tulis.nextDrift",
  "tulis.previousDrift",
  "tulis.showFlags",
  "tulis.reviewAllFixes",
  "tulis.chooseTerm",
  "tulis.rebuildIndex",
  "tulis.clearCache",
  "tulis.openReport",
  "tulis.recheckAfterFix",
  "tulis.showEvidence",
] as const;

/**
 * The built starter with other names for its commands and its view. VS Code
 * refuses a name that is taken, and the real starter holds them while the copy
 * is timed.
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
  // A view can be given a provider once only. If this name is missed, the
  // copy fails to start and the timing row says so.
  return renamed
    .split('"tulis.flags"')
    .join('"tulis.flagsTimed"')
    .split('"tulis.report"')
    .join('"tulis.reportTimed"');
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

/** What Show Flags answered: true once the panel's script has run. */
export function judgePanel(answer: unknown): Judgement {
  return answer === true
    ? { ok: true, detail: "" }
    : { ok: false, detail: "The panel's page did not say it was ready." };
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

/** Typed into a new page: a title, a word and a step that drift. */
export const FIX_TEXT =
  "# Invite Your Team\n\n## Before you begin\n\nCheck your e-mail first.\n\n1. Open the menu.\n2. Click the button\n";

export interface ExpectedFlag {
  /** Inside the flag, where the hover and the lightbulb are asked for. */
  readonly inside: Place;
  readonly start: Place;
  /** What the hover over it shows, among its other lines. */
  readonly hover: readonly string[];
  /** The quick fix offered on it, if there is one. */
  readonly fix: string | undefined;
}

/** The flags of that page, in page order. */
export const FIX_FLAGS: readonly ExpectedFlag[] = [
  {
    inside: { line: 0, character: 4 },
    start: { line: 0, character: 2 },
    hover: [
      "**Page title case** \u00b7 Strong",
      "You wrote: Title case",
      "House style: Sentence case",
      "No automatic fix",
    ],
    fix: undefined,
  },
  {
    inside: { line: 4, character: 13 },
    start: { line: 4, character: 11 },
    hover: [
      "**Wording: Email** \u00b7 Hint",
      'You wrote: "e-mail"',
      'House style: "email"',
    ],
    fix: 'Tulis: change to "email"',
  },
  {
    inside: { line: 7, character: 8 },
    start: { line: 7, character: 3 },
    hover: [
      "**Step end punctuation** \u00b7 Strong",
      "You wrote: No punctuation",
      "House style: Period",
    ],
    fix: "Tulis: change to house style (Period)",
  },
];

/**
 * The lines of a hover of Tulis's as a writer sees them, or undefined for
 * another extension's hover.
 */
export function tulisHover(markdown: string): string[] | undefined {
  if (!/^\*\*[^\n]*\*\* \u00b7 (Strong|Hint) {2}\n/.test(markdown)) {
    return undefined;
  }
  return markdown
    .split(/ {2}\n/)
    .map((line) =>
      line.replace(/&#(\d{1,7});/g, (_, code: string) =>
        String.fromCodePoint(Number(code)),
      ),
    );
}

// The last line of each hover: the link that opens the flag's evidence.
const EVIDENCE_LINK =
  /^\[Show evidence\]\(command:tulis\.showEvidence\?[A-Za-z0-9%._-]+\)$/;

/** `hovers` holds, for each expected flag, the Markdown of every hover there. */
export function judgeHovers(hovers: readonly (readonly string[])[]): Judgement {
  const wrong = FIX_FLAGS.flatMap(({ hover }, index) => {
    const ours = (hovers[index] ?? []).flatMap((markdown) => {
      const lines = tulisHover(markdown);
      return lines === undefined ? [] : [lines];
    });
    const [lines] = ours;
    const right =
      ours.length === 1 &&
      hover.every((line) => lines?.includes(line)) &&
      EVIDENCE_LINK.test(lines?.at(-1) ?? "") &&
      lines?.includes("No automatic fix") ===
        hover.includes("No automatic fix");
    return right ? [] : [`Flag ${String(index + 1)}: ${JSON.stringify(ours)}.`];
  });
  return { ok: wrong.length === 0, detail: wrong.join(" ") };
}

/** Titles of other extensions' actions don't count. */
function tulisTitles(titles: readonly string[]): string {
  return JSON.stringify(titles.filter((title) => title.startsWith("Tulis: ")));
}

export interface ActionFacts {
  /** For each expected flag, the titles of every action offered on it. */
  readonly onFlags: readonly (readonly string[])[];
  readonly onPage: readonly string[];
}

export function judgeActions({ onFlags, onPage }: ActionFacts): Judgement {
  const fixes = FIX_FLAGS.flatMap(({ fix }) =>
    fix === undefined ? [] : [fix],
  );
  const wrong = FIX_FLAGS.flatMap(({ fix }, index) => {
    const found = tulisTitles(onFlags[index] ?? []);
    return found === JSON.stringify(fix === undefined ? [] : [fix])
      ? []
      : [`Flag ${String(index + 1)}: ${found}.`];
  });
  if (tulisTitles(onPage) !== JSON.stringify(fixes)) {
    wrong.push(`Whole page: ${tulisTitles(onPage)}.`);
  }
  return { ok: wrong.length === 0, detail: wrong.join(" ") };
}

export type Direction = "next" | "previous";

/** From the top of the page: forward past the end, then back past the start. */
export const MOVES: readonly (readonly [Direction, number])[] = [
  ["next", 0],
  ["next", 1],
  ["next", 2],
  ["next", 0],
  ["previous", 2],
  ["previous", 1],
];

function sayPlace(place: Place | undefined): string {
  return place === undefined
    ? "nowhere"
    : `${String(place.line)}:${String(place.character)}`;
}

/** `places` holds where the cursor was after each move. */
export function judgeMoves(places: readonly Place[]): Judgement {
  const found = places.map(sayPlace).join(", ");
  const wanted = MOVES.map(([, flag]) => sayPlace(FIX_FLAGS[flag]?.start)).join(
    ", ",
  );
  const ok = found === wanted;
  return { ok, detail: ok ? "" : `Went to ${found}, not ${wanted}.` };
}

/** The quick fix that is applied. */
export const APPLIED = { flag: 1, before: "e-mail", after: "email" } as const;

/**
 * A text of this file, which has "\n" line endings, as a page with `eol`
 * holds it. A page with mixed line endings never equals it.
 */
export function inLineEndings(text: string, eol: string): string {
  return text.replaceAll("\n", eol);
}

export interface FixFacts {
  /** The page's text once the fix is in, and after one undo. */
  readonly fixed: string;
  readonly undone: string;
  /** The line ending the page has. */
  readonly eol: string;
  /** Whether Tulis flags the fixed place after the new check, and after the undo. */
  readonly flaggedAfterFix: boolean;
  readonly flaggedAfterUndo: boolean;
  /** The flags the new check returned, if it returned a list. */
  readonly rechecked: number | undefined;
}

export function judgeFix(facts: FixFacts): Judgement {
  const wrong: string[] = [];
  const typed = inLineEndings(FIX_TEXT, facts.eol);
  if (facts.fixed !== typed.replace(APPLIED.before, APPLIED.after)) {
    wrong.push("The fix did not change the text as expected.");
  }
  if (facts.rechecked !== FIX_FLAGS.length - 1) {
    wrong.push(`The new check gave ${String(facts.rechecked)} flags.`);
  }
  if (facts.flaggedAfterFix) wrong.push("The fixed word is still flagged.");
  if (facts.undone !== typed) {
    wrong.push("One undo did not give the old text back.");
  }
  if (!facts.flaggedAfterUndo) wrong.push("The flag did not come back.");
  return { ok: wrong.length === 0, detail: wrong.join(" ") };
}

/** Typed into a new page: a word and two steps that each have one fix. */
export const REVIEW_TEXT =
  "# Invite your team\n\n## Before you begin\n\nCheck your e-mail first.\n\n1. Open the menu\n2. Click the button\n";

/** The fixes of that page, in the order the preview lists them. */
const REVIEW_FIXES: readonly (readonly [string, string])[] = [
  ["e-mail", "email"],
  ["Open the menu", "Open the menu."],
  ["Click the button", "Click the button."],
];

/** Inside each flag that has a fix, in the same order. */
export const REVIEW_PLACES: readonly Place[] = [
  { line: 4, character: 13 },
  { line: 6, character: 8 },
  { line: 7, character: 8 },
];

/** The fix, counted from 0, that is unticked again. */
export const UNTICKED_FIX = 1;

/** Which fixes the text holds, counted from 1; undefined for another change. */
function fixesIn(text: string, eol: string): number[] | undefined {
  for (let ticks = 0; ticks < 2 ** REVIEW_FIXES.length; ticks += 1) {
    let made = REVIEW_TEXT;
    const held: number[] = [];
    REVIEW_FIXES.forEach(([before, after], index) => {
      if (((ticks >> index) & 1) === 0) return;
      made = made.replace(before, after);
      held.push(index + 1);
    });
    if (inLineEndings(made, eol) === text) return held;
  }
  return undefined;
}

/** `text` is the page after Apply, and `eol` the line ending the page has. */
export function judgeReview(
  opened: boolean,
  text: string,
  eol: string,
): Judgement {
  if (!opened) return { ok: false, detail: "The preview did not show." };
  const held = fixesIn(text, eol);
  const wanted = REVIEW_FIXES.flatMap((_fix, index) =>
    index === UNTICKED_FIX ? [] : [index + 1],
  );
  if (held?.join() === wanted.join()) return { ok: true, detail: "" };
  const seen =
    held === undefined
      ? "something else changed"
      : `it holds ${held.length === 0 ? "none" : held.join(", ")}`;
  return {
    ok: false,
    detail: `The page should hold fixes ${wanted.join(", ")}: ${seen}.`,
  };
}

export interface UndoFacts {
  /** Whether one undo gave the typed text back exactly. */
  readonly restored: boolean;
  /** How many of the places with a fix are flagged again. */
  readonly flagged: number;
}

export function judgeUndo({ restored, flagged }: UndoFacts): Judgement {
  const wrong: string[] = [];
  if (!restored) wrong.push("One undo did not give the old text back.");
  if (flagged !== REVIEW_FIXES.length) {
    wrong.push(
      `${String(flagged)} of ${String(REVIEW_FIXES.length)} flags came back.`,
    );
  }
  return { ok: wrong.length === 0, detail: wrong.join(" ") };
}

export interface DiscardFacts {
  readonly opened: boolean;
  readonly unchanged: boolean;
}

export function judgeDiscard({ opened, unchanged }: DiscardFacts): Judgement {
  if (!opened) return { ok: false, detail: "The preview did not show." };
  return unchanged
    ? { ok: true, detail: "" }
    : { ok: false, detail: "The page changed." };
}

/** What the local stats have counted about fixes. */
export interface FixCounts {
  readonly saved: number;
  readonly previews: number;
  /** Single fixes, of all checks together. */
  readonly fixed: number;
}

/** A part of a value read from a file, or undefined. */
function field(value: unknown, name: string): unknown {
  return typeof value === "object" && value !== null
    ? new Map(Object.entries(value)).get(name)
    : undefined;
}

function amount(value: unknown): number {
  return typeof value === "number" ? value : 0;
}

/** Zeros for a stats file that is missing or damaged. */
export function fixCounts(statsFile: string): FixCounts {
  let stats: unknown;
  try {
    stats = JSON.parse(statsFile);
  } catch {
    stats = undefined;
  }
  const checks = field(stats, "checks");
  const each: readonly unknown[] =
    typeof checks === "object" && checks !== null ? Object.values(checks) : [];
  return {
    saved: amount(field(stats, "fixesSaved")),
    previews: amount(field(stats, "fixPreviews")),
    fixed: [...each, field(stats, "teamGroups")].reduce<number>(
      (sum, counts) => sum + amount(field(counts, "fixed")),
      0,
    ),
  };
}

/** What one applied set and one discarded preview add. */
export const REVIEW_COUNTS: FixCounts = {
  saved: 1,
  previews: 1,
  fixed: REVIEW_FIXES.length - 1,
};

export function judgeCounted(before: FixCounts, after: FixCounts): Judgement {
  const added: FixCounts = {
    saved: after.saved - before.saved,
    previews: after.previews - before.previews,
    fixed: after.fixed - before.fixed,
  };
  const ok =
    added.saved === REVIEW_COUNTS.saved &&
    added.previews === REVIEW_COUNTS.previews &&
    added.fixed === REVIEW_COUNTS.fixed;
  const said = `Added: ${String(added.saved)} saved, ${String(added.previews)} previewed, ${String(added.fixed)} fixes.`;
  return { ok, detail: ok ? "" : said };
}

/** Typed text that uses a word of the sample pages' one word pair. */
export const PAIR_TEXT = "# Set up\n\nPress the big round button.\n";

export interface SaveFacts {
  /** The check that was dismissed; undefined when the page had none. */
  readonly check: string | undefined;
  /** The words of the pair that was answered; empty when none was found. */
  readonly words: readonly string[];
  /** What the worker said to the dismissal and to the answer. */
  readonly dismissed: unknown;
  readonly answered: unknown;
  /** The text of the writer's decision files, and of the team's words. */
  readonly decisions: string;
  readonly variants: string;
}

function isSaved(outcome: unknown): boolean {
  return (
    typeof outcome === "object" &&
    outcome !== null &&
    "kind" in outcome &&
    outcome.kind === "saved"
  );
}

export function judgeSaved(facts: SaveFacts): Judgement {
  const { check, words, decisions, variants } = facts;
  const wrong: string[] = [];
  if (check === undefined) wrong.push("No flag could be dismissed.");
  else if (!isSaved(facts.dismissed)) {
    wrong.push(`The dismissal gave ${JSON.stringify(facts.dismissed)}.`);
  } else if (!decisions.includes(check)) {
    wrong.push("The dismissal is not in .tulis/decisions.");
  }
  if (words.length !== 2) wrong.push("No word pair was found.");
  else if (!isSaved(facts.answered)) {
    wrong.push(`The answer gave ${JSON.stringify(facts.answered)}.`);
  } else if (!words.every((word) => variants.includes(word))) {
    wrong.push("The answer is not in .tulis/variants.yaml.");
  }
  return { ok: wrong.length === 0, detail: wrong.join(" ") };
}

/** A line of a page of the sample repo, or undefined when there is none. */
export type LineOf = (
  folder: string,
  name: string,
  line: number,
) => string | undefined;

/** True when a count is of the word that the flag's fix puts in. */
function countsHouseStyle(row: unknown): boolean {
  return (
    typeof row === "object" &&
    row !== null &&
    "label" in row &&
    typeof row.label === "string" &&
    row.label.includes(APPLIED.after)
  );
}

/** The named list inside a part of an answer, or an empty one. */
function listIn(value: unknown, part: string, list: string): unknown[] {
  if (typeof value !== "object" || value === null) return [];
  const inner: unknown = new Map(Object.entries(value)).get(part);
  if (typeof inner !== "object" || inner === null) return [];
  const found: unknown = new Map(Object.entries(inner)).get(list);
  return Array.isArray(found) ? found : [];
}

/** True when the example's place and text are really in the sample pages. */
function isInDocs(example: unknown, lineOf: LineOf): boolean {
  if (
    typeof example !== "object" ||
    example === null ||
    !("place" in example) ||
    !("folder" in example) ||
    !("text" in example)
  ) {
    return false;
  }
  const { place, folder, text } = example;
  if (
    typeof place !== "string" ||
    typeof folder !== "string" ||
    typeof text !== "string" ||
    text === ""
  ) {
    return false;
  }
  const colon = place.lastIndexOf(":");
  const line = Number(place.slice(colon + 1));
  return (
    colon > 0 &&
    lineOf(folder, place.slice(0, colon), line)?.includes(text) === true
  );
}

/** What the hover's link answered for the flag that has a word choice. */
export function judgeEvidence(answer: unknown, lineOf: LineOf): Judgement {
  if (typeof answer !== "object" || answer === null) {
    return { ok: false, detail: "No answer." };
  }
  const counts = listIn(answer, "counts", "rows");
  const examples = listIn(answer, "examples", "lines");
  const wrong: string[] = [];
  // Another flag of the page can have counts, examples and a button as well.
  if (!counts.some(countsHouseStyle)) wrong.push("No counts for the flag.");
  if (examples.length === 0) wrong.push("No examples.");
  const missing = examples.filter((example) => !isInDocs(example, lineOf));
  if (missing.length > 0) {
    wrong.push(`Not in the docs: ${JSON.stringify(missing)}.`);
  }
  if (!("apply" in answer) || answer.apply !== "Apply") {
    wrong.push("No Apply button.");
  }
  return wrong.length === 0
    ? { ok: true, detail: `${String(examples.length)} examples` }
    : { ok: false, detail: wrong.join(" ") };
}

export interface QuietFacts {
  /** Whether a page that could be checked was the active one. */
  readonly pageWasActive: boolean;
  /** The Markdown of every hover, and the titles of every action. */
  readonly hovers: readonly string[];
  readonly titles: readonly string[];
  readonly cursorMoved: boolean;
  /** What the hover's command answered. */
  readonly evidence: unknown;
}

export function judgeQuiet(facts: QuietFacts): Judgement {
  const { pageWasActive, hovers, titles, cursorMoved, evidence } = facts;
  const wrong: string[] = [];
  if (!pageWasActive) wrong.push(NOT_ACTIVE);
  if (hovers.some((markdown) => tulisHover(markdown) !== undefined)) {
    wrong.push("Tulis showed a hover.");
  }
  if (titles.some((title) => title.startsWith("Tulis: "))) {
    wrong.push("Tulis offered a fix.");
  }
  if (cursorMoved) wrong.push("The cursor moved.");
  if (evidence !== undefined) wrong.push("Tulis showed evidence.");
  return { ok: wrong.length === 0, detail: wrong.join(" ") };
}

/** The title of the report's tab. */
export const REPORT_TITLE = "House style report";

export interface ReportFacts {
  /** What the command answered: true once the page has shown a report. */
  readonly answer: unknown;
  /** The titles of the tabs that hold a page of an extension's own. */
  readonly tabs: readonly string[];
}

export function judgeReport({ answer, tabs }: ReportFacts): Judgement {
  const wrong: string[] = [];
  if (answer !== true) wrong.push("The page did not show a report.");
  if (!tabs.includes(REPORT_TITLE)) {
    wrong.push(`No tab is titled "${REPORT_TITLE}": ${JSON.stringify(tabs)}.`);
  }
  return { ok: wrong.length === 0, detail: wrong.join(" ") };
}

/** How VS Code numbers the severity "Information". */
const INFORMATION = 2;

export interface Problem {
  readonly start: Place;
  readonly end: Place;
  readonly severity: number;
}

export interface ProblemFacts {
  /** The flags Validate returned for the page. */
  readonly flags: readonly ReturnedFlag[] | undefined;
  /** Tulis's diagnostics of the page with the setting on, and then off. */
  readonly listed: readonly Problem[];
  readonly after: readonly Problem[];
}

function sayRange({ start, end }: { start: Place; end: Place }): string {
  return `${sayPlace(start)}-${sayPlace(end)}`;
}

export function judgeProblems(facts: ProblemFacts): Judgement {
  const { flags, listed, after } = facts;
  if (flags === undefined || flags.length === 0) {
    return { ok: false, detail: "The page has no flags to list." };
  }
  const wrong: string[] = [];
  const wanted = flags.map(sayRange).sort().join(", ");
  const found = listed.map(sayRange).sort().join(", ");
  if (found !== wanted) {
    wrong.push(`Listed at ${found || "nowhere"}, not ${wanted}.`);
  }
  if (listed.some(({ severity }) => severity !== INFORMATION)) {
    wrong.push("Not all are Information.");
  }
  if (after.length > 0) {
    wrong.push(`${String(after.length)} still listed with the setting off.`);
  }
  return wrong.length === 0
    ? { ok: true, detail: `${String(listed.length)} listed` }
    : { ok: false, detail: wrong.join(" ") };
}

export interface WholePageFacts {
  /** How many flags the page has without the setting, and with it. */
  readonly changedOnly: number | undefined;
  readonly whole: number | undefined;
}

export function judgeWholePage({
  changedOnly,
  whole,
}: WholePageFacts): Judgement {
  const said = `${String(changedOnly)} flags on the changed line, ${String(whole)} on the whole page`;
  const ok =
    changedOnly !== undefined &&
    whole !== undefined &&
    changedOnly > 0 &&
    whole > changedOnly;
  return { ok, detail: said };
}

export interface CacheFacts {
  /** What the two commands answered. */
  readonly cleared: unknown;
  readonly rebuilt: unknown;
  /** The names in .git/tulis after clearing, and after rebuilding. */
  readonly left: readonly string[];
  readonly back: readonly string[];
}

export function judgeCache(facts: CacheFacts): Judgement {
  const { cleared, rebuilt, left, back } = facts;
  const wrong: string[] = [];
  if (cleared !== true) wrong.push("Clear Cache did not answer true.");
  if (left.join(", ") !== "stats.json") {
    wrong.push(`After clearing: ${left.join(", ") || "nothing"}.`);
  }
  if (rebuilt !== true) wrong.push("Rebuild Index did not answer true.");
  if (!back.includes("cache")) wrong.push("No cache after rebuilding.");
  return { ok: wrong.length === 0, detail: wrong.join(" ") };
}

/** Typed for the term row: one page that writes the word both ways. */
export const TERM_TEXT =
  "# Set up the term\n\nCheck your email first.\n\nThen open your e-mail.\n";

export interface TermFacts {
  /** The words flagged before the choice, after it, and after taking back. */
  readonly before: readonly string[];
  readonly chosen: readonly string[];
  readonly after: readonly string[];
  /** What the worker said to the two choices. */
  readonly saved: unknown;
  readonly takenBack: unknown;
  /** The team's words file before the choice and after taking it back. */
  readonly oldFile: string;
  readonly newFile: string;
}

export function judgeTerm(facts: TermFacts): Judgement {
  const { before, chosen, after, saved, takenBack } = facts;
  const wrong: string[] = [];
  const said = (words: readonly string[]) => words.join(", ") || "nothing";
  if (said(before) !== "e-mail") wrong.push(`Before: ${said(before)}.`);
  if (!isSaved(saved)) wrong.push(`Choosing gave ${JSON.stringify(saved)}.`);
  if (said(chosen) !== "email") wrong.push(`Chosen: ${said(chosen)}.`);
  if (!isSaved(takenBack)) {
    wrong.push(`Taking back gave ${JSON.stringify(takenBack)}.`);
  }
  if (said(after) !== "e-mail") wrong.push(`After: ${said(after)}.`);
  if (facts.newFile !== facts.oldFile) {
    wrong.push(".tulis/variants.yaml is not as it was.");
  }
  return { ok: wrong.length === 0, detail: wrong.join(" ") };
}

export interface FolderFacts {
  /** What the worker said to learning each folder. */
  readonly notRepo: unknown;
  readonly noMain: unknown;
}

function problemOf(outcome: unknown): string {
  return typeof outcome === "object" &&
    outcome !== null &&
    "problem" in outcome &&
    typeof outcome.problem === "string"
    ? outcome.problem
    : JSON.stringify(outcome);
}

export function judgeFolders({ notRepo, noMain }: FolderFacts): Judgement {
  const found = `${problemOf(notRepo)}, ${problemOf(noMain)}`;
  return { ok: found === "not-a-repo, no-prod-branch", detail: found };
}

export const CLICK_HEADING = "Real clicks";

/** Every check of the window that is clicked in, in the order shown. */
export const CLICK_CHECKS = [
  "Clicking Validate draws a highlight",
  "The panel lists the flag",
  "Clicking the flag goes to its line",
  "Clicking Apply puts the fix in",
  "The undo key takes the fix back",
] as const;

/** One row for every expected check: anything not reported has failed. */
export function clickRows(found: readonly Row[]): Row[] {
  return CLICK_CHECKS.map(
    (name) =>
      found.find((row) => row.name === name) ?? {
        name,
        ok: false,
        detail: "No result from the window.",
      },
  );
}

/** A new page with one thing to flag. It is never committed. */
export const CLICK_PAGE = "docs/clicked-page.md";
export const CLICK_TEXT =
  "# Set up the new page\n\n## Before you begin\n\nCheck your e-mail first.\n\n1. Open the menu.\n2. Click the button.\n";
export const CLICK_WORD = "e-mail";
export const CLICK_FIXED_TEXT = CLICK_TEXT.replace(CLICK_WORD, "email");
/** Where the word is, counted from 0 as VS Code does. */
export const CLICK_LINE = 4;

/** What the window says about the page, written over and over. */
export interface ClickState {
  readonly vscode: string;
  readonly line: number;
  readonly text: string;
  /** The line ending the page has. */
  readonly eol: string;
}

/** Undefined when it isn't a whole, sound state. */
export function parseClickState(text: string): ClickState | undefined {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return undefined;
  }
  if (
    typeof value !== "object" ||
    value === null ||
    !("vscode" in value) ||
    typeof value.vscode !== "string" ||
    !("line" in value) ||
    typeof value.line !== "number" ||
    !("text" in value) ||
    typeof value.text !== "string" ||
    !("eol" in value) ||
    (value.eol !== "\n" && value.eol !== "\r\n")
  ) {
    return undefined;
  }
  const { vscode, line, text: held, eol } = value;
  return { vscode, line, text: held, eol };
}

/** A place on screen, in the window's own pixels. */
export interface Box {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

/** A highlight as drawn, with the CSS colour behind it. */
export interface Mark extends Box {
  readonly background: string;
}

export interface Drawn {
  readonly marks: readonly Mark[];
  /** Where the word itself is drawn, when the page shows it. */
  readonly word: Box | undefined;
}

const LEEWAY_PX = 3;

function canBeSeen(color: string): boolean {
  const parts = /^rgba?\(([^()]*)\)$/.exec(color)?.[1]?.split(",");
  if (parts === undefined) return false;
  return parts.length === 3 || Number(parts[3]) > 0;
}

/** Same left and right edges, and the same middle height. */
function liesOver(mark: Box, word: Box): boolean {
  const near = (a: number, b: number) => Math.abs(a - b) <= LEEWAY_PX;
  return (
    near(mark.x, word.x) &&
    near(mark.x + mark.width, word.x + word.width) &&
    near(mark.y + mark.height / 2, word.y + word.height / 2)
  );
}

function sayBox({ x, y, width, height }: Box): string {
  const say = (pixels: number) => String(Math.round(pixels));
  return `${say(x)},${say(y)} (${say(width)} by ${say(height)})`;
}

function highlightProblems({ marks, word }: Drawn): string[] {
  if (marks.length === 0) return ["No highlight is drawn."];
  if (word === undefined) {
    return [`The word "${CLICK_WORD}" is not on the page.`];
  }
  const sized = marks.filter((mark) => mark.width > 0 && mark.height > 0);
  if (sized.length === 0) return ["The highlight has no size."];
  const seen = sized.filter((mark) => canBeSeen(mark.background));
  if (seen.length === 0) {
    const colors = sized.map((mark) => mark.background).join(", ");
    return [`The highlight has no background that can be seen: ${colors}.`];
  }
  const astray = seen.filter((mark) => !liesOver(mark, word));
  if (astray.length > 0) {
    const places = astray.map(sayBox).join(" and ");
    return [`The highlight is at ${places}, not over ${sayBox(word)}.`];
  }
  return [];
}

function judged(wrong: readonly string[]): Judgement {
  return { ok: wrong.length === 0, detail: wrong.join(" ") };
}

export interface HighlightFacts {
  /** The highlights drawn before the click. */
  readonly before: readonly Mark[];
  readonly after: Drawn;
}

export function judgeHighlight({ before, after }: HighlightFacts): Judgement {
  return judged([
    ...(before.length > 0
      ? ["A highlight was drawn before Validate was clicked."]
      : []),
    ...highlightProblems(after),
  ]);
}

/** `flags` holds the words of each listed flag. */
export function judgeListed(flags: readonly string[] | undefined): Judgement {
  if (flags === undefined) return judged(["The Tulis panel is not showing."]);
  const [first] = flags;
  if (first === undefined) return judged(["The panel lists no flag."]);
  if (flags.length > 1) {
    return judged([`The panel lists ${String(flags.length)} flags, not one.`]);
  }
  return judged(
    first.includes(CLICK_WORD)
      ? []
      : [`The panel lists "${first}", with no "${CLICK_WORD}".`],
  );
}

export interface WentFacts {
  /** The cursor's line before the click and after it, counted from 0. */
  readonly from: number;
  readonly to: number;
}

export function judgeWent({ from, to }: WentFacts): Judgement {
  if (from === CLICK_LINE) {
    return judged(["The cursor was on the flag's line before the click."]);
  }
  return judged(
    to === CLICK_LINE
      ? []
      : [
          `The cursor is on line ${String(to + 1)}, not line ${String(CLICK_LINE + 1)}.`,
        ],
  );
}

export interface AppliedFacts {
  readonly text: string;
  readonly eol: string;
  readonly marks: readonly Mark[];
}

export function judgeApplied({ text, eol, marks }: AppliedFacts): Judgement {
  return judged([
    ...(text === inLineEndings(CLICK_FIXED_TEXT, eol)
      ? []
      : [`The page reads ${JSON.stringify(text)}.`]),
    ...(marks.length > 0 ? ["A highlight is still drawn."] : []),
  ]);
}

export interface UndoneFacts {
  /** False when the fix never went in, so there was nothing to undo. */
  readonly applied: boolean;
  readonly text: string;
  readonly eol: string;
  readonly drawn: Drawn;
}

export function judgeUndone({
  applied,
  text,
  eol,
  drawn,
}: UndoneFacts): Judgement {
  if (!applied) return judged(["There was no fix to take back."]);
  return judged([
    ...(text === inLineEndings(CLICK_TEXT, eol)
      ? []
      : [`The page reads ${JSON.stringify(text)}.`]),
    ...highlightProblems(drawn),
  ]);
}
