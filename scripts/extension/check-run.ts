// The parts of the VS Code check that touch the system: running the program,
// stopping it, and reading what it left behind.
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { readdir, readFile, stat } from "node:fs/promises";
import { basename, join } from "node:path";
import { findLogErrors, hasLogEntries, type Row } from "./check-parts.ts";

const MAX_FILE_BYTES = 5 * 1024 * 1024;

export interface RunOptions {
  readonly program: string;
  readonly args: readonly string[];
  /** The whole environment: nothing is added from this process. */
  readonly env: NodeJS.ProcessEnv;
  /** Stops the program when it fires. */
  readonly signal: AbortSignal;
  /** How long a stopped program may take to close before it is forced. */
  readonly graceMs?: number;
}

/**
 * Runs the program until it closes or `signal` fires. It gets a process group
 * of its own, so what it started can be stopped with it, and nothing else.
 */
export function runProgram(options: RunOptions): Promise<Row> {
  const { program, args, env, signal, graceMs = 5000 } = options;
  const name = "VS Code closed cleanly";
  const stopped = "Stopped: time ran out, or by you.";
  if (signal.aborted) {
    return Promise.resolve({ name, ok: false, detail: stopped });
  }
  return new Promise((resolve) => {
    const child = spawn(program, args, {
      env,
      stdio: "ignore",
      detached: true,
    });
    const stopGroup = (how: NodeJS.Signals): void => {
      if (child.pid === undefined) return;
      try {
        // A negative number means the whole group.
        process.kill(-child.pid, how);
      } catch {
        // Nothing of it is running any more.
      }
    };
    let force: NodeJS.Timeout | undefined;
    const stop = (): void => {
      stopGroup("SIGTERM");
      force = setTimeout(() => {
        stopGroup("SIGKILL");
      }, graceMs);
    };
    const finish = (ok: boolean, detail: string): void => {
      clearTimeout(force);
      signal.removeEventListener("abort", stop);
      resolve({ name, ok, detail });
    };
    child.once("error", (error) => {
      finish(false, `It could not start: ${error.message}`);
    });
    child.once("exit", (code, killedBy) => {
      // Whatever it started and left behind goes too.
      stopGroup("SIGKILL");
      if (signal.aborted) finish(false, stopped);
      else if (code === 0) finish(true, "");
      else finish(false, `code ${String(code ?? killedBy)}`);
    });
    signal.addEventListener("abort", stop);
  });
}

export async function readSmallFile(path: string): Promise<string | undefined> {
  try {
    if ((await stat(path)).size > MAX_FILE_BYTES) return undefined;
    return await readFile(path, "utf8");
  } catch {
    return undefined;
  }
}

export async function checkLogs(
  userData: string,
  ignore: readonly string[],
): Promise<Row> {
  const name = "No errors in the extension log";
  const logs = join(userData, "logs");
  const files = existsSync(logs)
    ? (await readdir(logs, { recursive: true })).filter(
        (path) => basename(path) === "exthost.log",
      )
    : [];
  if (files.length === 0) {
    return { name, ok: false, detail: "No extension log was found." };
  }
  const errors: string[] = [];
  for (const file of files) {
    const log = await readSmallFile(join(logs, file));
    if (log === undefined || !hasLogEntries(log)) {
      return { name, ok: false, detail: "The extension log can't be read." };
    }
    errors.push(...findLogErrors(log, ignore));
  }
  const [first] = errors;
  return first === undefined
    ? { name, ok: true, detail: "" }
    : { name, ok: false, detail: `${String(errors.length)}: ${first}` };
}

/**
 * VS Code writes argv.json in its portable folder at every first start. When
 * it is not there, VS Code used the person's own home folder instead.
 */
export function checkKeptApart(temp: string): Row {
  const ok = existsSync(join(temp, "argv.json"));
  return {
    name: "VS Code used the throwaway folder",
    ok,
    detail: ok ? "" : "It may have changed your own VS Code settings.",
  };
}
