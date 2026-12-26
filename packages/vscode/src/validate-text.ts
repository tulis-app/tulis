// The words Tulis shows a writer about checking a page. None of them hold text
// from a page or a repo, apart from a folder's name in the log line.
import { folderName } from "./log-text.js";
import type {
  CheckOutcome,
  Failed,
  NotCheckedReason,
  PageFlag,
} from "./worker/messages.js";

export const LEARNING_STATUS = "Tulis: learning your house style...";

/** The status bar text while a folder is learned, with numbers once there are some. */
export function learningStatus(
  progress: { readonly done: number; readonly total: number } | undefined,
): string {
  if (progress === undefined) return LEARNING_STATUS;
  const done = progress.done.toLocaleString("en-US");
  const total = progress.total.toLocaleString("en-US");
  return `Tulis: learning your house style (${done} / ${total} docs)`;
}

/** The one notice after a folder is first learned. It names nothing. */
export function learnedNotice(conventions: number, docs: number): string {
  return `Tulis learned ${counted(conventions, "convention")} from ${counted(docs, "doc")}.`;
}
export const CHECKING_STATUS = "Tulis: checking...";
export const STATUS_TOOLTIP = "List this page's flags";
export const PAUSED_MESSAGE = "Tulis is paused until you trust this folder.";
export const NO_PAGE_MESSAGE =
  "Open a Markdown or MDX page first, then run Validate.";
export const SAVE_FIRST_MESSAGE = "Not checked: save the page first.";
export const OPEN_FOLDER_MESSAGE =
  "Not checked: open the folder this page is in first.";
export const SHOW_LOG = "Show Log";
export const OPEN_FILE = "Open File";
export const OPEN_SETTINGS_FILE = "Open Settings File";
export const CHOOSE_BRANCH = "Choose Branch";
export const OPEN_REPORT = "Open House Style Report";
export const TOO_LONG_MESSAGE = "Not checked: this took too long. Try again.";
export const SHALLOW_MESSAGE =
  "Shallow clone: past edits can't be used, so flags are less sure.";
export const OPEN_A_FOLDER_MESSAGE = "Open a folder first.";
export const CACHE_CLEARED_MESSAGE =
  "Cache cleared. Tulis learns your docs again on the next Validate.";
export const NO_CACHE_MESSAGE = "No cache to clear.";
export const CLEAR_FAILED_MESSAGE =
  "Couldn't clear the cache. See the Tulis log.";
export const REPORT_TITLE = "House style report";
export const READING_MESSAGE = "Reading your docs...";
export const OPEN_REPORT_FOLDER_MESSAGE =
  "Open the folder this report is about first.";
export const STOPPED_MESSAGE =
  "Tulis stopped working. Reload the window to start it again.";
export const BRANCH_QUESTION = "Which branch holds your published docs?";
export const RUN_VALIDATE_MESSAGE = "Run Validate first.";
export const NO_FLAGS_MESSAGE = "No flags on this page.";
export const NO_FIXES_MESSAGE = "No automatic fixes on this page.";

/** What the hover over a flag says around the flag's own words. */
export const LEVEL_NAMES = {
  strong: "Strong",
  hint: "Hint",
} satisfies Record<PageFlag["level"], string>;

export const HOVER_LABELS = {
  youWrote: "You wrote",
  "house-style": "House style",
  suggestion: "Suggestion",
  usedIn: "Used in",
} satisfies Record<string, string>;

export const NO_AUTOMATIC_FIX = "No automatic fix";

/** The words around a flag's evidence, in the hover and the side panel. */
export const SHOW_EVIDENCE = "Show evidence";
export const APPLY_FIX = "Apply";
export const COUNTS_HEADING = "Your docs";
export const EXAMPLES_HEADING = "Examples";
export const FINDING_EXAMPLES = "Finding examples...";
export const NO_EXAMPLES = "No examples found.";
export const EXAMPLES_FAILED = "Couldn't look for examples.";
export const EXAMPLE_FROM_MAIN_MESSAGE =
  "Opened the main branch's version, not your copy.";
export const EXAMPLE_NOT_OPENED_MESSAGE = "Couldn't open this example.";

type CheckedLines = Extract<CheckOutcome, { kind: "checked" }>["lines"];

const KIB = 1024;
const MIB = KIB * 1024;

const sizeFormat = new Intl.NumberFormat("en-US", {
  minimumFractionDigits: 0,
  maximumFractionDigits: 1,
});

export function counted(n: number, noun: string): string {
  return `${n.toLocaleString("en-US")} ${n === 1 ? noun : `${noun}s`}`;
}

/** `found` docs were read, and `needed` are needed. */
export function tooFewDocsMessage({
  found,
  needed,
}: {
  readonly found: number;
  readonly needed: number;
}): string {
  return `Tulis needs at least ${counted(needed, "doc")} to learn conventions and found ${found.toLocaleString("en-US")}.`;
}

export function rebuiltMessage(conventions: number, docs: number): string {
  return `Rebuilt: ${counted(conventions, "convention")} from ${counted(docs, "doc")}.`;
}

/** The longest branch name a notice holds. */
const MAX_NAMED_BRANCH = 40;
// Characters that reorder or break the words around them, or can't be seen.
const UNSEEN =
  /[\p{Cc}\u00ad\u061c\u200b-\u200f\u2028\u2029\u202a-\u202e\u2060-\u2064\u2066-\u2069\ufeff]/gu;
/** Characters that break a line or reorder the words around them. */
export const UNSAFE =
  /[\p{Cc}\u061c\u200e\u200f\u2028\u2029\u202a-\u202e\u2066-\u2069]/gu;
// What a quick pick draws as an icon.
const ICON = /\$\([A-Za-z0-9-]+(?:~[A-Za-z]+)?\)/g;

/** True when a branch's name can be part of a notice. */
export function isNameable(branch: string): boolean {
  return (
    branch.length <= MAX_NAMED_BRANCH &&
    // Also checked on arrival. "[" would let a notice hold a link.
    !branch.includes("[") &&
    branch.search(UNSEEN) === -1
  );
}

/** A branch's name, or a word, as a quick pick shows it: as written, and all of it seen. */
export function branchLabel(branch: string): string {
  return branch
    .replace(ICON, (icon) => `\\${icon}`)
    .replace(UNSEEN, (character) => {
      const code = character.charCodeAt(0).toString(16).toUpperCase();
      return `<U+${code.padStart(4, "0")}>`;
    });
}

/** "<file> has a mistake on line 4." */
export function mistakeIn(file: string, line: number | undefined): string {
  const where = line === undefined ? "" : ` on line ${String(line)}`;
  return `${file} has a mistake${where}.`;
}

export function docCount(docs: number): string {
  return counted(docs, "doc");
}

/** An example's file and line. `line` counts from 0, and is shown from 1. */
export function examplePlace(name: string, line: number): string {
  return `${name}:${String(line + 1)}`;
}

/** "512 bytes", "12.5 KB", "1 MB" (1,024 base), as the command line writes it. */
export function formatSize(bytes: number): string {
  if (bytes < KIB) return counted(bytes, "byte");
  const kb = sizeFormat.format(bytes / KIB);
  // 1,048,575 bytes rounds to "1,024" KB, which reads better as MB.
  if (bytes < MIB && kb !== "1,024") return `${kb} KB`;
  return `${sizeFormat.format(bytes / MIB)} MB`;
}

/**
 * The status bar text for a checked page. `flags` are the ones shown now, and
 * `hadFlags` says whether the check found any.
 */
export function resultStatus(
  flags: readonly PageFlag[],
  lines: CheckedLines,
  hadFlags: boolean,
): string {
  if (flags.length === 0) {
    if (hadFlags) return "Tulis: no flags left";
    return lines === "changed"
      ? "Tulis: no flags on the lines you changed"
      : "Tulis: no flags on this page";
  }
  const strong = flags.filter((flag) => flag.level === "strong").length;
  const hints = flags.length - strong;
  const parts: string[] = [];
  if (strong > 0) parts.push(`${strong.toLocaleString("en-US")} strong`);
  if (hints > 0) parts.push(counted(hints, "hint"));
  return `Tulis: ${counted(flags.length, "flag")} (${parts.join(", ")})`;
}

/** The status bar text as the side panel says it, without the "Tulis: ". */
export function panelSummary(status: string): string {
  const said = status.replace(/^Tulis: /, "");
  return said.charAt(0).toUpperCase() + said.slice(1);
}

/** `count` is the number of ticks the preview will show. */
export function reviewFixesButton(count: number): string {
  return `Review all fixes (${count.toLocaleString("en-US")})`;
}

export function moreFlagsNote(shown: number, total: number): string {
  return `Showing the first ${shown.toLocaleString("en-US")} of ${counted(total, "flag")}.`;
}

/** A flag's level and line. `line` counts from 0, and is shown from 1. */
export function flagPlace(level: PageFlag["level"], line: number): string {
  return `${LEVEL_NAMES[level]} · line ${String(line + 1)}`;
}

export function notCheckedMessage(reason: NotCheckedReason): string {
  switch (reason.kind) {
    case "not-markdown":
      return "Not checked: not a Markdown page.";
    case "missing":
      return SAVE_FIRST_MESSAGE;
    case "not-in-docs-set":
      return "Not checked: outside your docs set.";
    case "too-large":
      return `Not checked: ${formatSize(reason.size)}, over the ${formatSize(reason.limit)} limit (maxFileSize in .tulis/config.yaml).`;
    case "non-english":
      return "Not checked: doesn't look like English.";
    case "invalid-mdx":
      return reason.line === undefined
        ? "Not checked: MDX error."
        : `Not checked: MDX error on line ${String(reason.line)}.`;
    case "too-deep":
      return "Not checked: Markdown nested too deeply.";
    case "unreadable":
      return "Not checked: can't be read.";
    case "time-limit":
      return "Not checked: took too long to read.";
    case "link":
      return "Not checked: the page is a link or in a linked folder.";
    case "outside-repo":
      return "Not checked: outside this repo.";
    case "bad-name":
      return "Not checked: unsafe characters in its name.";
  }
}

export function failedMessage({
  problem,
  branch,
  file,
  line,
}: Pick<Failed, "problem" | "branch" | "file" | "line">): string {
  switch (problem) {
    case "not-a-repo":
      return "Not checked: this folder isn't a git repo.";
    case "folder-gone":
      return "Not checked: this folder was moved or deleted.";
    case "no-branches":
      return "Not checked: this repo has no branches yet. Commit your docs first.";
    case "no-git":
      return "Not checked: Tulis needs Git 2.25 or later and couldn't use one.";
    case "no-prod-branch":
      return branch === undefined || !isNameable(branch)
        ? "Not checked: can't find the main branch."
        : `Not checked: can't find the main branch (tried origin/${branch} and ${branch}).`;
    case "team-file":
      if (file !== undefined) return `Not checked: ${mistakeIn(file, line)}`;
      return 'Not checked: a file in .tulis needs fixing. Run "tulis index" in a terminal to see what\'s wrong.';
    case "other":
      return "Not checked: something went wrong. See the Tulis log.";
  }
}

/** The log line for a report that could not be built. */
export function reportFailedLine(
  folder: string,
  errorName: string | undefined,
): string {
  const name = errorName === undefined ? "" : ` (${errorName})`;
  return `${folderName(folder)}: couldn't build the report${name}.`;
}

/** The log line for a cache that could not be cleared. */
export function clearFailedLine(
  folder: string,
  errorName: string | undefined,
): string {
  const name = errorName === undefined ? "" : ` (${errorName})`;
  return `${folderName(folder)}: couldn't clear the cache${name}.`;
}

/** The log line for a check that was given up. It never names the page. */
export function checkTooLongLine(folder: string): string {
  return `${folderName(folder)}: a check of a page took too long.`;
}

/** The log line for a check that failed. It never names the page. */
export function checkFailedLine(
  folder: string,
  errorName: string | undefined,
): string {
  const name = errorName === undefined ? "" : ` (${errorName})`;
  return `${folderName(folder)}: couldn't check a page${name}.`;
}
