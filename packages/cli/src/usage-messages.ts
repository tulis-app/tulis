/**
 * The wording of help and of usage errors. Help is built from our own names and
 * descriptions; anything typed goes through `toSafeText`.
 */
import { toSafeText } from "@tulis/pena";
import type { Command } from "commander";
import { labelledLines, type Cell } from "./layout.js";
import type { Style } from "./style.js";

const SAFE_OPTIONS = { maxLength: 300 };
/** Keeps the descriptions of every help page in the same column. */
const HELP_LABEL_WIDTH = 18;

/** What the mapper needs to know about the command that raised the error. */
export interface UsageContext {
  /** For example "tulis" or "tulis index". */
  readonly commandPath: string;
  /** The allowed values of each option that has a fixed list, by long name. */
  readonly choices: Readonly<Record<string, readonly string[]>>;
}

const ERROR_PREFIX = "error: ";
const SUGGESTION_START = "\n(Did you mean ";
const SUGGESTION_END = "?)";

/** A name in bold, then what follows it unpainted. */
function helpRow(
  name: string,
  rest: string,
  description: string,
  style: Style,
) {
  const tail = rest === "" ? "" : ` ${rest}`;
  const label: Cell = {
    text: `${name}${tail}`,
    paint: (text) => `${style.bold(name)}${text.slice(name.length)}`,
  };
  return { label, values: [{ text: description }] };
}

/** The list that `tulis --help` prints. */
export function topHelp(style: Style): string {
  const commands: readonly (readonly [string, string, string])[] = [
    ["check", "<pages>", "Check pages against your house style"],
    ["fix", "<page>", "Show fixes for a page (--write saves them)"],
    ["report", "", "Show your house style"],
    ["dismiss", "<check>", "Say a check is wrong for your docs"],
    ["variants", "", "See suggested word pairs"],
    ["discover", "<folders>", "Find words spelled more than one way"],
    ["index", "", "Read every doc again"],
    ["stats", "", "Show your Tulis counts"],
    ["init", "", "Set up Tulis for this repo"],
    ["clean", "", "Clear the cache (--all clears your stats too)"],
  ];
  const rows = commands.map(([name, rest, description]) =>
    helpRow(name, rest, description, style),
  );
  const flower = {
    label: { text: "<flower>" },
    values: [{ text: "Try typing a flower's name :)" }],
  };
  return `${[
    style.bold("tulis <command>"),
    "",
    ...labelledLines([...rows, flower], { labelWidth: HELP_LABEL_WIDTH }),
    "",
    "Options for one command: tulis <command> --help",
  ].join("\n")}\n`;
}

/** "tulis variants accept <ID>": the command's names, then its arguments. */
function usageLine(command: Command): string {
  const names: string[] = [];
  for (let at: Command | null = command; at !== null; at = at.parent) {
    names.unshift(at.name());
  }
  const args = command.registeredArguments.map((arg) => `<${arg.name()}>`);
  return [...names, ...args].join(" ");
}

/** One command's help: usage, what it does, then its options and subcommands. */
export function commandHelp(command: Command, style: Style): string {
  const description = command.description();
  const subcommands = command.commands.map((sub) =>
    helpRow(
      sub.name(),
      sub.registeredArguments.map((arg) => `<${arg.name()}>`).join(" "),
      sub.description(),
      style,
    ),
  );
  const options = command.options.map((option) => {
    const [name = "", ...rest] = option.flags.split(" ");
    return helpRow(name, rest.join(" "), option.description, style);
  });
  const rows = labelledLines([...subcommands, ...options], {
    labelWidth: HELP_LABEL_WIDTH,
  });
  return `${[
    style.bold(usageLine(command)),
    ...(description === "" ? [] : ["", description]),
    ...(rows.length === 0 ? [] : ["", ...rows]),
  ].join("\n")}\n`;
}

function safe(text: string): string {
  return toSafeText(text, SAFE_OPTIONS);
}

function quoted(text: string): string {
  return `"${safe(text)}"`;
}

/** "a", "a or b", "a, b or c". */
function joinChoices(choices: readonly string[]): string {
  if (choices.length <= 1) {
    return choices.join("");
  }
  return `${choices.slice(0, -1).join(", ")} or ${choices[choices.length - 1] ?? ""}`;
}

interface Split {
  readonly body: string;
  /** Commander's suggestion, safe for display, or undefined. */
  readonly suggestion: string | undefined;
}

/** Separates commander's "(Did you mean x?)" line from the message. */
function splitSuggestion(text: string): Split {
  const at = text.lastIndexOf(SUGGESTION_START);
  if (at < 0 || !text.endsWith(SUGGESTION_END)) {
    return { body: text, suggestion: undefined };
  }
  const names = text.slice(
    at + SUGGESTION_START.length,
    text.length - SUGGESTION_END.length,
  );
  return { body: text.slice(0, at), suggestion: safe(names) };
}

/** The text between a known start and end, or undefined when they don't frame it. */
function between(text: string, start: string, end: string): string | undefined {
  if (!text.startsWith(start) || !text.endsWith(end)) {
    return undefined;
  }
  if (text.length < start.length + end.length) {
    return undefined;
  }
  return text.slice(start.length, text.length - end.length);
}

/** The suggestion when there is one, otherwise where to look. */
function nextStep(suggestion: string | undefined, helpCommand: string): string {
  return suggestion === undefined
    ? `See ${helpCommand} --help`
    : `Did you mean ${suggestion}?`;
}

function unknownCommand(
  text: string,
  context: UsageContext,
): string | undefined {
  const { body, suggestion } = splitSuggestion(text);
  const name = between(body, "unknown command '", "'");
  if (name === undefined) {
    return undefined;
  }
  return `No command ${quoted(name)}. ${nextStep(suggestion, context.commandPath)}`;
}

function unknownOption(
  text: string,
  context: UsageContext,
): string | undefined {
  const { body, suggestion } = splitSuggestion(text);
  const name = between(body, "unknown option '", "'");
  if (name === undefined) {
    return undefined;
  }
  return `No option ${quoted(name)}. ${nextStep(suggestion, context.commandPath)}`;
}

/** The long name in commander's flags, for example "--format" from "--format <format>". */
function longName(flags: string): string {
  const found = flags
    .split(" ")
    .map((part) => part.replace(",", ""))
    .find((part) => part.startsWith("--"));
  return found ?? flags;
}

function invalidChoice(text: string): string | undefined {
  const optionStart = "option '";
  const valueStart = "' argument '";
  const invalidEnd = "' is invalid.";
  const choicesStart = " Allowed choices are ";
  if (!text.startsWith(optionStart) || !text.endsWith(".")) {
    return undefined;
  }
  const flagsEnd = text.indexOf(valueStart);
  const invalidAt = text.lastIndexOf(invalidEnd);
  if (flagsEnd < 0 || invalidAt < flagsEnd + valueStart.length) {
    return undefined;
  }
  const rest = text.slice(invalidAt + invalidEnd.length);
  if (!rest.startsWith(choicesStart)) {
    return undefined;
  }
  const flags = text.slice(optionStart.length, flagsEnd);
  const value = text.slice(flagsEnd + valueStart.length, invalidAt);
  const choices = rest.slice(choicesStart.length, rest.length - 1).split(", ");
  return `${safe(longName(flags))} is ${joinChoices(choices.map((choice) => safe(choice)))}, not ${quoted(value)}.`;
}

function optionMissingValue(
  text: string,
  context: UsageContext,
): string | undefined {
  const flags = between(text, "option '", "' argument missing");
  if (flags === undefined) {
    return undefined;
  }
  const name = longName(flags);
  const choices = context.choices[name];
  const start = `${safe(name)} needs a value`;
  return choices === undefined
    ? `${start}.`
    : `${start}: ${joinChoices(choices.map((c) => safe(c)))}.`;
}

function excessArguments(
  text: string,
  context: UsageContext,
): string | undefined {
  const start = "too many arguments";
  const expectedAt = text.indexOf(". Expected ");
  const gotAt = text.indexOf(" but got ");
  if (!text.startsWith(start) || expectedAt < 0 || gotAt < expectedAt) {
    return undefined;
  }
  const detailsAt = text.indexOf(": ", gotAt);
  if (detailsAt < 0 || !text.endsWith(".")) {
    return undefined;
  }
  const expected = text.slice(expectedAt + ". Expected ".length, gotAt);
  const words = text
    .slice(detailsAt + 2, text.length - 1)
    .replaceAll(", ", " ");
  const got = `but got ${quoted(words)}.`;
  if (expected.startsWith("0 ")) {
    return `${context.commandPath} takes no arguments, ${got}`;
  }
  if (context.commandPath === "tulis dismiss") {
    return `${context.commandPath} dismisses one check at a time, ${got}`;
  }
  if (context.commandPath === "tulis fix") {
    return `${context.commandPath} takes one page, ${got}`;
  }
  if (
    context.commandPath === "tulis variants accept" ||
    context.commandPath === "tulis variants reject"
  ) {
    return `${context.commandPath} takes one ID at a time, ${got}`;
  }
  return undefined;
}

function missingArgument(context: UsageContext): string {
  switch (context.commandPath) {
    case "tulis discover":
      return "Which folders? For example: tulis discover docs-repo";
    case "tulis dismiss":
      return "Which check? Copy the name from a flag in tulis check.";
    case "tulis variants accept":
    case "tulis variants reject":
      return "Which pair? See the list: tulis variants";
    default:
      return `Which page? For example: ${context.commandPath} docs/index.md`;
  }
}

/** The fallback: commander's own words, first letter capitalised, safe. */
function otherError(text: string): string {
  return text
    .split("\n")
    .map((line, index) => {
      const shown = safe(line);
      return index === 0
        ? `${shown.charAt(0).toUpperCase()}${shown.slice(1)}`
        : shown;
    })
    .join("\n");
}

/**
 * Commander's error text (with its trailing newline) in plain words, with a
 * trailing newline. Matches the fixed message formats of commander 15.1.0.
 */
export function usageErrorMessage(raw: string, context: UsageContext): string {
  const withoutNewline = raw.endsWith("\n") ? raw.slice(0, -1) : raw;
  const text = withoutNewline.startsWith(ERROR_PREFIX)
    ? withoutNewline.slice(ERROR_PREFIX.length)
    : withoutNewline;
  const message =
    unknownCommand(text, context) ??
    unknownOption(text, context) ??
    invalidChoice(text) ??
    optionMissingValue(text, context) ??
    excessArguments(text, context) ??
    (text.startsWith("missing required argument '")
      ? missingArgument(context)
      : undefined) ??
    otherError(text);
  return `${message}\n`;
}
