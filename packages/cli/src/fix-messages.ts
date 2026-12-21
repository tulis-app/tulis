/**
 * The wording of `tulis fix`. Every value that came from the repo goes
 * through `toSafeText`, so a page can't send terminal codes to the writer.
 */
import { toSafeText, type FixHunk } from "@tulis/pena";
import { formatPlural } from "./format.js";
import { REF_OPTIONS, safePath, tookSentence } from "./messages.js";

const DIFF_LINE_OPTIONS = { maxLength: 2000 };

/** Characters that can be typed in a shell command without quotes. */
const PLAIN_ARGUMENT_CHARACTERS = new Set(
  "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789._-/\\",
);

/** The page as the writer typed it, safe for a terminal, in quotes when it needs them. */
export function fixArgumentText(argument: string): string {
  const safe = toSafeText(argument, REF_OPTIONS);
  for (const character of safe) {
    if (!PLAIN_ARGUMENT_CHARACTERS.has(character)) {
      return `"${safe}"`;
    }
  }
  return safe;
}

/** The scope the writer asked for, as it is typed in a command. */
function scopeFlag(scopeIsFile: boolean): string {
  return scopeIsFile ? " --scope file" : "";
}

/**
 * A command the writer can copy. A page name that starts with a dash goes
 * after `--`, or the command would read it as an option.
 */
function commandFor(
  name: "fix" | "check",
  argument: string,
  scopeIsFile: boolean,
  write: boolean,
): string {
  const options = `${scopeFlag(scopeIsFile)}${write ? " --write" : ""}`;
  const page = fixArgumentText(argument);
  return argument.startsWith("-")
    ? `tulis ${name}${options} -- ${page}`
    : `tulis ${name} ${page}${options}`;
}

export function fixCanFixMessage(count: number, file: string): string {
  return `Tulis can fix ${formatPlural(count, "place")} in ${safePath(file)}.`;
}

export function fixDoneMessage(count: number, file: string): string {
  return `Tulis fixed ${formatPlural(count, "place")} in ${safePath(file)}.`;
}

export function fixNothingMessage(file: string): string {
  return `Tulis found nothing to fix in ${safePath(file)}.`;
}

/** "@@ line 40 @@", "@@ lines 52 to 53 @@", "@@ after line 9 @@" or "@@ at the start @@". */
export function fixHunkHeader(hunk: FixHunk): string {
  if (hunk.before.length === 0) {
    const after = hunk.beforeStart - 1;
    return after <= 0
      ? "@@ at the start @@"
      : `@@ after line ${String(after)} @@`;
  }
  if (hunk.before.length === 1) {
    return `@@ line ${String(hunk.beforeStart)} @@`;
  }
  const last = hunk.beforeStart + hunk.before.length - 1;
  return `@@ lines ${String(hunk.beforeStart)} to ${String(last)} @@`;
}

function diffLine(sign: "-" | "+", line: string): string {
  return `${sign}${toSafeText(line, DIFF_LINE_OPTIONS)}`;
}

/** The changed lines as a diff: two heading lines, then each hunk. */
export function fixDiffLines(
  file: string,
  hunks: readonly FixHunk[],
): string[] {
  const page = safePath(file);
  const lines = [`--- ${page}`, `+++ ${page} (fixed)`];
  for (const hunk of hunks) {
    lines.push(fixHunkHeader(hunk));
    for (const line of hunk.before) lines.push(diffLine("-", line));
    for (const line of hunk.after) lines.push(diffLine("+", line));
  }
  return lines;
}

/** What to run to save the fixes. */
export function fixHowToSaveLines(
  argument: string,
  scopeIsFile: boolean,
): string[] {
  return [
    "Nothing has changed yet. To make these changes, run:",
    `  ${commandFor("fix", argument, scopeIsFile, true)}`,
  ];
}

/** The places no fix covers, or undefined when there are none. */
export function fixLeftMessage(
  left: number,
  argument: string,
  scopeIsFile: boolean,
): string | undefined {
  if (left <= 0) return undefined;
  const command = commandFor("check", argument, scopeIsFile, false);
  return left === 1
    ? `1 other place needs a person: run ${command} to see it.`
    : `${formatPlural(left, "other place")} need a person: run ${command} to see them.`;
}

export function fixTookMessage(
  prod: { readonly branch: string; readonly ref: string; commit: string },
  elapsedMs: number,
): string {
  return tookSentence(prod, elapsedMs);
}

export function fixChangedMessage(file: string): string {
  return `Tulis didn't save ${safePath(file)} because it changed while Tulis was checking it. Run the command again.`;
}

export function fixNotUtf8Message(file: string): string {
  return `Tulis didn't save ${safePath(file)} because it has characters that aren't valid UTF-8, and saving would change them. Fix the page by hand, or save it as UTF-8 first.`;
}
