import { toSafeText } from "@tulis/pena";

const SAFE_OPTIONS = { maxLength: 300 };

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
  /** Commander's suggestion, quoted for display, or undefined. */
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
  const oneOf = "one of ";
  const suggestion = names.startsWith(oneOf)
    ? `one of ${names
        .slice(oneOf.length)
        .split(", ")
        .map((name) => quoted(name))
        .join(", ")}`
    : quoted(names);
  return { body: text.slice(0, at), suggestion };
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

function suggestionSentence(suggestion: string | undefined): string {
  return suggestion === undefined ? "" : ` Did you mean ${suggestion}?`;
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
  return `Tulis has no command called ${quoted(name)}.${suggestionSentence(suggestion)} Run ${context.commandPath} --help to see the commands.`;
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
  return `Tulis doesn't know the option ${quoted(name)}.${suggestionSentence(suggestion)} Run ${context.commandPath} --help to see the options.`;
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
  return `${quoted(value)} isn't a choice for ${safe(longName(flags))}. Use ${joinChoices(choices.map((choice) => safe(choice)))}.`;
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
  const use =
    choices === undefined
      ? ""
      : ` Use ${joinChoices(choices.map((c) => safe(c)))}.`;
  return `${safe(name)} needs a value.${use}`;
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
    return `${context.commandPath} doesn't take anything after it, ${got}`;
  }
  if (context.commandPath === "tulis dismiss") {
    return `${context.commandPath} dismisses one check at a time, ${got}`;
  }
  if (context.commandPath === "tulis fix") {
    return `${context.commandPath} fixes one page at a time, ${got}`;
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
  if (context.commandPath === "tulis discover") {
    return "Tell Tulis which docs folder to read, for example: tulis discover ../docs";
  }
  if (context.commandPath === "tulis dismiss") {
    return "Tell Tulis which check to dismiss, for example: tulis dismiss term.sign-in";
  }
  if (context.commandPath === "tulis fix") {
    return "Tell Tulis which page to fix, for example: tulis fix docs/index.md";
  }
  for (const action of ["accept", "reject"]) {
    if (context.commandPath === `tulis variants ${action}`) {
      return `Tell Tulis which pair to ${action}, for example: tulis variants ${action} <id>. Run tulis variants to see the IDs.`;
    }
  }
  return "Tell Tulis which page to check, for example: tulis check docs/index.md";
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
