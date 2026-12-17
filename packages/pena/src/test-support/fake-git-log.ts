// Test-only helper. Never import it from product code.
import { PassThrough } from "node:stream";
import type { GitExecutable } from "../git/find-git.js";
import type { GitExit, GitRunner } from "../git/git-runner.js";

export interface FakeGitLog {
  readonly runner: GitRunner;
  /** Writes a chunk to git's output. */
  readonly write: (chunk: Buffer) => void;
  /** Ends the output, then exits git. */
  readonly exit: (exit?: Partial<GitExit>) => void;
  readonly stopCalls: () => number;
  /** "stop" and "exited", in the order they happened. */
  readonly events: string[];
  /** The arguments of each `start` call. */
  readonly startedArgs: () => readonly (readonly string[])[];
}

export interface FakeGitLogOptions {
  /** How long a stopped git takes to exit, in milliseconds. */
  readonly stopDelayMs?: number;
  /** Runs once, just after `start` returns, to play the output. */
  readonly onStart?: (fake: FakeGitLog) => void;
}

/**
 * A stand-in runner whose `start` hands out a git whose output the test
 * writes. `run` is refused, so a test sees any call it did not expect.
 */
export function makeFakeGitLog(
  git: GitExecutable,
  options: FakeGitLogOptions = {},
): FakeGitLog {
  const stdout = new PassThrough();
  const events: string[] = [];
  const started: string[][] = [];
  let stops = 0;
  let finish: (value: GitExit) => void = () => undefined;
  const exited = new Promise<GitExit>((resolve) => {
    finish = (value) => {
      events.push("exited");
      resolve(value);
    };
  });
  const runner: GitRunner = {
    git,
    repoDir: process.cwd(),
    run: () => Promise.reject(new Error("unexpected run")),
    start: (_command, args) => {
      started.push([...args]);
      if (options.onStart !== undefined) {
        setImmediate(() => options.onStart?.(fake));
      }
      return {
        stdin: new PassThrough(),
        stdout,
        exited,
        stop() {
          stops += 1;
          events.push("stop");
          setTimeout(() => {
            finish({ exitCode: null, signal: "SIGKILL", stderr: "" });
          }, options.stopDelayMs ?? 0);
        },
      };
    },
  };
  const fake: FakeGitLog = {
    runner,
    write: (chunk) => {
      stdout.write(chunk);
    },
    exit: (exit = {}) => {
      stdout.end();
      stdout.once("end", () => {
        finish({ exitCode: 0, signal: null, stderr: "", ...exit });
      });
      stdout.resume();
    },
    stopCalls: () => stops,
    events,
    startedArgs: () => started,
  };
  return fake;
}
