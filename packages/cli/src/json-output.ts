/**
 * The JSON every command prints with `--format json`: one object, with the
 * facts about the run first and the command's own fields after them. A run
 * that stops with exit code 2 has an `error` field instead of those.
 */
import type { CliIo } from "./cli-io.js";
import { writeLines, type CommandInput } from "./commands/command-input.js";
import type { ErrorCode } from "./error-code.js";
import { readCliVersion } from "./version.js";
import { escapeLogCommandsInJson, inGitHubActions } from "./workflow-log.js";

/** JSON format version. Adding a field keeps it; removing or changing one bumps it. */
export const OUTPUT_SCHEMA_VERSION = 1;

/** The exit code of a run that could not do what was asked. */
export const FAILED_EXIT_CODE = 2;

/** What went wrong: a fixed code for scripts and the sentence people read. */
export interface OutputError {
  readonly code: ErrorCode;
  /** Already safe for a terminal, and without colour. */
  readonly message: string;
}

/** Whole milliseconds since the command started. */
export function elapsedSince(startedAt: number): number {
  return Math.round(performance.now() - startedAt);
}

/** Writes JSON text to stdout. In GitHub Actions, nothing in it can be read as a command. */
export function writeJsonText(io: CliIo, json: string): void {
  io.stdout.write(
    inGitHubActions(io.env) ? escapeLogCommandsInJson(json) : json,
  );
}

/** Prints one command's result. `fields` must not repeat a name used here. */
export function printJson(
  input: CommandInput,
  warnings: readonly string[],
  fields: Readonly<Record<string, unknown>>,
): void {
  const output = {
    schemaVersion: OUTPUT_SCHEMA_VERSION,
    tulisVersion: readCliVersion(),
    command: input.command,
    elapsedMs: elapsedSince(input.startedAt),
    warnings,
    ...fields,
  };
  writeJsonText(input.io, `${JSON.stringify(output, null, 2)}\n`);
}

/** Prints why a run stopped. `command` is null when no command was recognised. */
export function printJsonError(
  io: CliIo,
  command: string | null,
  error: OutputError,
  warnings: readonly string[] = [],
): void {
  const output = {
    schemaVersion: OUTPUT_SCHEMA_VERSION,
    tulisVersion: readCliVersion(),
    command,
    warnings,
    error: { code: error.code, message: error.message },
  };
  writeJsonText(io, `${JSON.stringify(output, null, 2)}\n`);
}

/**
 * Ends a JSON run that could not do what was asked: the sentence on stderr for
 * people, after the warnings that explain it, and the error object on stdout.
 */
export function failWithJson(
  input: CommandInput,
  error: OutputError,
  warnings: readonly string[] = [],
): number {
  writeLines(input.io, [...warnings, error.message]);
  printJsonError(input.io, input.command, error, warnings);
  return FAILED_EXIT_CODE;
}

/** True when the last `--format` before any `--` asks for JSON. */
export function asksForJson(args: readonly string[]): boolean {
  const end = args.indexOf("--");
  const options = end < 0 ? args : args.slice(0, end);
  let json = false;
  options.forEach((arg, index) => {
    if (arg === "--format") {
      json = options[index + 1] === "json";
    } else if (arg.startsWith("--format=")) {
      json = arg === "--format=json";
    }
  });
  return json;
}
