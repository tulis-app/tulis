#!/usr/bin/env node
import type { CliIo } from "./cli-io.js";
import { createTerminalPrompt } from "./terminal-prompt.js";
import { runCli } from "./run-cli.js";

/** The working folder, or "" when it can't be read (for example, it was deleted). */
function currentFolder(): string {
  try {
    return process.cwd();
  } catch {
    return "";
  }
}

const io: CliIo = {
  cwd: currentFolder(),
  env: process.env,
  stdout: process.stdout,
  stderr: process.stderr,
  prompt: createTerminalPrompt(process.stdin, process.stdout),
};

// A closed pipe (for example `tulis report | head`) is not a failure; any
// other stream error is.
function handleStreamError(error: NodeJS.ErrnoException): void {
  if (error.code !== "EPIPE") {
    process.exitCode = 2;
  }
}
process.stdout.on("error", handleStreamError);
process.stderr.on("error", handleStreamError);

const code = await runCli(process.argv.slice(2), io);
if (process.exitCode === undefined || code !== 0) {
  process.exitCode = code;
}
