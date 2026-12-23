/**
 * The wording of `tulis fix`. Every value that came from the repo goes
 * through `toSafeText`, so a page can't send terminal codes to the writer.
 */
import { toSafeText, type FixHunk } from "@tulis/pena";
import { formatPlural } from "./format.js";
import { labelledLines } from "./layout.js";
import { checkLineMessage, REF_OPTIONS, safePath } from "./messages.js";
import { PLAIN_STYLE, type Style } from "./style.js";

const DIFF_LINE_OPTIONS = { maxLength: 2000 };
/** Room for "Line 100" and every shorter line number. */
const LINE_LABEL_WIDTH = 8;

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

/** Under the page name when the fixes are only shown. */
export function fixNotSavedMessage(count: number): string {
  return `${formatPlural(count, "fix", "fixes")}, not saved yet`;
}

/** "3 flags need a person" */
function needPersonText(left: number): string {
  return `${formatPlural(left, "flag")} ${left === 1 ? "needs" : "need"} a person`;
}

export interface FixResultInput {
  /** Flags that no fix covers. */
  readonly left: number;
  /** The page as the writer typed it. */
  readonly argument: string;
  readonly scopeIsFile: boolean;
}

/** The first sentence, then the flags left over and how to see them. */
function resultLine(
  sentence: string,
  { left, argument, scopeIsFile }: FixResultInput,
  style: Style,
): string {
  if (left <= 0) return sentence;
  const command = commandFor("check", argument, scopeIsFile, false);
  return `${sentence} ${needPersonText(left)}: ${style.accent(command)}`;
}

export function fixDoneLine(
  count: number,
  input: FixResultInput,
  style: Style = PLAIN_STYLE,
): string {
  return resultLine(
    `${formatPlural(count, "fix", "fixes")} saved.`,
    input,
    style,
  );
}

export function fixNothingLine(
  input: FixResultInput,
  style: Style = PLAIN_STYLE,
): string {
  return resultLine("Nothing to fix.", input, style);
}

/** A page name, safe for a terminal, as the first line. */
export function fixPageLine(file: string, style: Style = PLAIN_STYLE): string {
  return style.bold(safePath(file));
}

interface DiffEntry {
  readonly line: number;
  readonly removed: readonly string[];
  readonly added: readonly string[];
}

/**
 * One entry for each line when a hunk takes out as many lines as it puts in,
 * and one for the whole hunk otherwise. A line that did not change is left out.
 */
function diffEntries(hunk: FixHunk): DiffEntry[] {
  const { beforeStart, before, after } = hunk;
  if (before.length !== after.length) {
    return [{ line: beforeStart, removed: before, added: after }];
  }
  return before.flatMap((removed, i) => {
    const added = after[i];
    if (added === undefined || added === removed) return [];
    return [{ line: beforeStart + i, removed: [removed], added: [added] }];
  });
}

/** Each entry: its line number, then the lines taken out and put in. */
export function fixDiffLines(
  hunks: readonly FixHunk[],
  style: Style = PLAIN_STYLE,
): string[] {
  const cell = (
    sign: "-" | "+",
    line: string,
    paint: (text: string) => string,
  ) => ({ text: `${sign} ${toSafeText(line, DIFF_LINE_OPTIONS)}`, paint });
  return labelledLines(
    hunks.flatMap(diffEntries).map(({ line, removed, added }) => ({
      label: { text: checkLineMessage(line), paint: style.dim },
      values: [
        ...removed.map((text) => cell("-", text, style.removed)),
        ...added.map((text) => cell("+", text, style.added)),
      ],
    })),
    { labelWidth: LINE_LABEL_WIDTH },
  );
}

/** What to run to save the fixes, and to see the flags that are left. */
export function fixNextLines(
  { left, argument, scopeIsFile }: FixResultInput,
  style: Style = PLAIN_STYLE,
): string[] {
  const save = commandFor("fix", argument, scopeIsFile, true);
  const see = commandFor("check", argument, scopeIsFile, false);
  const note = `  (${needPersonText(left)})`;
  const row = (label: string, value: string, paint: (t: string) => string) => ({
    label: { text: label, paint: style.dim },
    values: [{ text: value, paint }],
  });
  return labelledLines([
    row("Save them", save, style.accent),
    ...(left <= 0
      ? []
      : [
          row(
            "See the rest",
            `${see}${note}`,
            () => style.accent(see) + style.dim(note),
          ),
        ]),
  ]);
}

export function fixChangedMessage(file: string): string {
  return `Not saved: ${safePath(file)} changed during the check. Run it again.`;
}

export function fixNotUtf8Message(file: string): string {
  return `Not saved: ${safePath(file)} isn't valid UTF-8, and saving would change it. Save it as UTF-8 first.`;
}
