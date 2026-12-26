// The parts of the VS Code check that touch the system: running the program,
// stopping it, and reading what it left behind.
import { execFile, spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { cp, readdir, readFile, stat, writeFile } from "node:fs/promises";
import { basename, join } from "node:path";
import { Readable, Writable } from "node:stream";
import { setTimeout as sleep } from "node:timers/promises";
import {
  findLogErrors,
  hasLogEntries,
  renameCommands,
  windowsStopCommand,
  type Row,
} from "./check-parts.ts";

const MAX_FILE_BYTES = 5 * 1024 * 1024;
const STOP_COMMAND_LIMIT_MS = 10_000;

/** The program's file descriptors 3 and 4, seen from this side. */
export interface DebugPipe {
  readonly commands: Writable;
  readonly answers: Readable;
}

export interface RunOptions {
  readonly program: string;
  readonly args: readonly string[];
  /** The whole environment: nothing is added from this process. */
  readonly env: NodeJS.ProcessEnv;
  /** Stops the program when it fires. */
  readonly signal: AbortSignal;
  /** How long a stopped program may take to close before it is forced. */
  readonly graceMs?: number;
  /** When set, the program gets the two pipes and they are handed to this. */
  readonly pipe?: (pipe: DebugPipe) => void;
}

/**
 * Runs the program until it closes or `signal` fires. What it started is
 * stopped with it, and nothing else: elsewhere than on Windows it gets a
 * process group of its own for that, and on Windows its tree of processes is
 * stopped, at once, since there is no gentle way there.
 */
export function runProgram(options: RunOptions): Promise<Row> {
  const { program, args, env, signal, graceMs = 5000, pipe } = options;
  const name = "VS Code closed cleanly";
  const stopped = "Stopped: time ran out, or by you.";
  if (signal.aborted) {
    return Promise.resolve({ name, ok: false, detail: stopped });
  }
  const windows = process.platform === "win32";
  return new Promise((resolve) => {
    const child = spawn(program, args, {
      env,
      stdio:
        pipe === undefined
          ? "ignore"
          : ["ignore", "ignore", "ignore", "pipe", "pipe"],
      detached: !windows,
    });
    const [, , , commands, answers] = child.stdio;
    if (
      pipe !== undefined &&
      commands instanceof Writable &&
      answers instanceof Readable
    ) {
      // A program that closes its end early must not stop this one.
      commands.on("error", () => undefined);
      answers.on("error", () => undefined);
      pipe({ commands, answers });
    }
    const stopGroup = (how: NodeJS.Signals): void => {
      if (child.pid === undefined) return;
      try {
        // A negative number means the whole group.
        process.kill(-child.pid, how);
      } catch {
        // Nothing of it is running any more.
      }
    };
    const stopTree = (): void => {
      if (child.pid === undefined) return;
      const { file, args } = windowsStopCommand(child.pid, process.env);
      // What it prints is not passed on.
      execFile(
        file,
        [...args],
        { windowsHide: true, timeout: STOP_COMMAND_LIMIT_MS },
        (error) => {
          if (error !== null) child.kill();
        },
      );
    };
    let force: NodeJS.Timeout | undefined;
    const stop = (): void => {
      if (windows) {
        stopTree();
        return;
      }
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
      // Whatever it started and left behind goes too. Not on Windows: a tree
      // can't be found once its first process has ended, and that process's
      // number may already belong to another program.
      if (!windows) stopGroup("SIGKILL");
      // Something that left the group could still hold them open.
      commands?.destroy();
      answers?.destroy();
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

/**
 * Writes the copy of the starter whose start is timed into `folder`, with the
 * engine and word list where that copy looks for them, and returns its path.
 * `dist` is the built extension's folder, which is only read.
 */
export async function writeTimedStarter(
  dist: string,
  folder: string,
): Promise<string> {
  const built = await readSmallFile(join(dist, "bundle", "extension.js"));
  if (built === undefined) throw new Error("The built starter can't be read.");
  const copy = renameCommands(built);
  for (const part of [join("bundle", "engine"), "seeds"]) {
    await cp(join(dist, part), join(folder, part), { recursive: true });
  }
  // Without this, Node may not read the engine's .js files as modules.
  await writeFile(join(folder, "package.json"), '{ "type": "module" }\n');
  const file = join(folder, "bundle", "starter.mjs");
  await writeFile(file, copy);
  return file;
}

/** The files with this name under the profile's log folder. */
async function findLogFiles(userData: string, name: string): Promise<string[]> {
  const logs = join(userData, "logs");
  if (!existsSync(logs)) return [];
  const paths = await readdir(logs, { recursive: true });
  return paths
    .filter((path) => basename(path) === name)
    .map((path) => join(logs, path));
}

/**
 * What Tulis wrote to its own log channel. Undefined when there is no such
 * file yet, or one can't be read.
 */
export async function readTulisLog(
  userData: string,
): Promise<string | undefined> {
  let files: string[];
  try {
    files = await findLogFiles(userData, "Tulis.log");
  } catch {
    // VS Code can change the log folders while they are being listed.
    return undefined;
  }
  if (files.length === 0) return undefined;
  const texts: string[] = [];
  for (const file of files) {
    const text = await readSmallFile(file);
    if (text === undefined) return undefined;
    texts.push(text);
  }
  return texts.join("\n");
}

/**
 * Reads Tulis's log until `wanted` is true of it or the time is up, and
 * returns what it read last. VS Code writes its logs a little late.
 */
export async function waitForTulisLog(
  userData: string,
  wanted: (log: string) => boolean,
  limitMs: number,
): Promise<string | undefined> {
  const deadline = Date.now() + limitMs;
  let log = await readTulisLog(userData);
  while ((log === undefined || !wanted(log)) && Date.now() < deadline) {
    await sleep(200);
    log = await readTulisLog(userData);
  }
  return log;
}

export async function checkLogs(
  userData: string,
  ignore: readonly string[],
): Promise<Row> {
  const name = "No errors in the extension log";
  const files = await findLogFiles(userData, "exthost.log");
  if (files.length === 0) {
    return { name, ok: false, detail: "No extension log was found." };
  }
  const errors: string[] = [];
  for (const file of files) {
    const log = await readSmallFile(file);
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
