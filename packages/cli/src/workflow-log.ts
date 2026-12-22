/**
 * GitHub Actions reads every line a step prints, on stdout and stderr, for
 * commands: `::name ...::` at the start of a line (after white space), and the
 * older `##[name]` anywhere in a line. Text from a doc, a file name or a typed
 * argument could hold either, so these functions stop it from being read as a
 * command. Nothing else about the text changes.
 */
import type { CliIo } from "./cli-io.js";

const LINE_BREAK = /(\r\n|\r|\n)/;
// The extra character is white space to GitHub but not to JavaScript.
const LEADING_COMMAND = /^([\s\u0085]*):(?=:)/;

/** True when the run is a step of a GitHub Actions job. */
export function inGitHubActions(env: NodeJS.ProcessEnv): boolean {
  return env["GITHUB_ACTIONS"] === "true";
}

/** The text with a space put into anything GitHub would read as a command. */
export function breakLogCommands(text: string): string {
  return text
    .replaceAll("##[", "## [")
    .split(LINE_BREAK)
    .map((part) => part.replace(LEADING_COMMAND, "$1: "))
    .join("");
}

/**
 * The same JSON value, written so that no `##[` appears in it. In JSON text
 * those characters can only be inside a string, where `[` has this other form.
 */
export function escapeLogCommandsInJson(json: string): string {
  return json.replaceAll("##[", "##\\u005b");
}

/** In GitHub Actions, everything written to stderr has its commands broken. */
export function withSafeStderr(io: CliIo): CliIo {
  if (!inGitHubActions(io.env)) {
    return io;
  }
  return {
    ...io,
    stderr: {
      isTTY: io.stderr.isTTY === true,
      write: (text) => io.stderr.write(breakLogCommands(text)),
    },
  };
}
