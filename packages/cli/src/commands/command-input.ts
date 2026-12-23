import type { CliIo } from "../cli-io.js";
import { breakLogCommands, inGitHubActions } from "../workflow-log.js";

/** What a command needs to run. */
export interface CommandInput {
  readonly io: CliIo;
  /** The clock for "3 days ago"; tests pass a fixed date. */
  readonly now: () => Date;
  /** performance.now() when the subcommand started. */
  readonly startedAt: number;
}

/** Writes each line to stderr with a line break. */
export function writeLines(
  io: CliIo,
  lines: readonly (string | undefined)[],
): void {
  for (const line of lines) {
    if (line !== undefined) {
      io.stderr.write(`${line}\n`);
    }
  }
}

/** Writes the lines to stdout. In GitHub Actions, none of them can be read as a command. */
export function printLines(io: CliIo, lines: readonly string[]): void {
  const text = `${lines.join("\n")}\n`;
  io.stdout.write(inGitHubActions(io.env) ? breakLogCommands(text) : text);
}
