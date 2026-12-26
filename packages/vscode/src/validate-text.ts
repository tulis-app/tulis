// The words Tulis shows a writer about checking a page. None of them hold text
// from a page or a repo, apart from a folder's name in the log line.
import { folderName } from "./log-text.js";
import type {
  CheckOutcome,
  FolderProblem,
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
      return "Not checked: outside your docs set (include and exclude in .tulis/config.yaml).";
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

export function failedMessage(problem: FolderProblem): string {
  switch (problem) {
    case "not-a-repo":
      return "Not checked: this folder isn't a git repo, so there are no docs to learn from.";
    case "no-git":
      return "Not checked: Tulis needs Git 2.25 or later and couldn't use one.";
    case "no-prod-branch":
      return "Not checked: couldn't find the main branch.";
    case "team-file":
      return 'Not checked: a file in .tulis needs fixing. Run "tulis index" in a terminal to see what\'s wrong.';
    case "other":
      return "Not checked: something went wrong. See the Tulis log.";
  }
}

/** The log line for a check that failed. It never names the page. */
export function checkFailedLine(
  folder: string,
  errorName: string | undefined,
): string {
  const name = errorName === undefined ? "" : ` (${errorName})`;
  return `${folderName(folder)}: couldn't check a page${name}.`;
}
