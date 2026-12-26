/**
 * When a program's output has ended. Node waits for the output of a program it
 * started until every holder of the pipe has let go of it, and another program
 * can hold it long after ours has exited: on Windows one started at the same
 * moment by another thread, elsewhere a child that was left running. So after
 * the exit the output only gets some time to end.
 */

import type { ChildProcess, ExecFileException } from "node:child_process";
import type { Readable } from "node:stream";

/** How long output may stay quiet, after the program has exited, before it is let go. */
export const CLOSE_GRACE_MS = 2000;
/** Data that keeps coming after the exit is waited for this long, and no longer. */
export const MAX_AFTER_EXIT_MS = 10_000;
/** How long the command that stops a program may take. */
export const STOP_COMMAND_TIMEOUT_MS = 10_000;
/** How often a program is run when its output does not end. */
export const OUTPUT_TRIES = 3;

/**
 * The output is looked at this many times in each grace. Looks are counted, not
 * only time: a thread that is busy for seconds looks late, and must not take
 * output it had no chance to read for output that is held.
 */
const LOOKS_PER_GRACE = 8;
/** Looks that are left once nobody needs the output any more. */
const LOOKS_WHEN_HURRIED = 2;

export type OutputEnd =
  /** All of the output has arrived. */
  | "ended"
  /** The output did not end, so it may be cut short. */
  | "let-go";

/**
 * Calls `then` once the event loop has read what has arrived. A thread that was
 * busy runs its late timers before it looks, and what is waiting to be read
 * must count. It takes three turns for a pipe's end to be read and its closing
 * to be reported. Returns a function that calls it off.
 */
function afterNewInput(then: () => void): () => void {
  let turns = 3;
  const turn = (): void => {
    turns -= 1;
    if (turns === 0) {
      then();
    } else {
      next = setImmediate(turn);
    }
  };
  let next = setImmediate(turn);
  return () => {
    clearImmediate(next);
  };
}

/** How many bytes have arrived on a child's pipe, read or not. */
function bytesRead(stream: Readable | null): number {
  return stream !== null &&
    "bytesRead" in stream &&
    typeof stream.bytesRead === "number"
    ? stream.bytesRead
    : 0;
}

export interface OutputWatch {
  /** Nobody needs the output any more, so it gets only a moment to end once the program has exited. */
  readonly hurry: () => void;
}

/**
 * Calls `onEnd` once, when the child's output has ended or has been let go: it
 * stayed open after the exit, with nothing arriving for `graceMs`, or for
 * MAX_AFTER_EXIT_MS whatever arrived. Letting go destroys our end of stdout and
 * stderr. Call it right after starting the child. It adds no "data" listener,
 * so it does not change how the output is read.
 */
export function watchOutputEnd(
  child: ChildProcess,
  onEnd: (end: OutputEnd) => void,
  graceMs: number = CLOSE_GRACE_MS,
): OutputWatch {
  // A shorter grace, as in tests, shortens the longest wait with it.
  const longestMs = graceMs * (MAX_AFTER_EXIT_MS / CLOSE_GRACE_MS);
  const stepMs = Math.ceil(graceMs / LOOKS_PER_GRACE);
  let over = false;
  let received = 0;
  let exitedAt = 0;
  let looks = 0;
  let quietLooks = 0;
  /** Set by hurry(): the look that is the last one. */
  let lastLook = Infinity;
  let timer: NodeJS.Timeout | undefined;
  let callOff: (() => void) | undefined;

  const noteNewData = (): void => {
    const now = bytesRead(child.stdout) + bytesRead(child.stderr);
    if (now !== received) {
      received = now;
      quietLooks = 0;
    }
  };
  const isTimeUp = (): boolean =>
    looks >= lastLook ||
    quietLooks >= LOOKS_PER_GRACE ||
    (looks >= LOOKS_PER_GRACE && performance.now() - exitedAt >= longestMs);
  const letGo = (): void => {
    over = true;
    onEnd("let-go");
    child.stdout?.destroy();
    child.stderr?.destroy();
  };
  const wait = (): void => {
    const left = exitedAt + longestMs - performance.now();
    timer = setTimeout(
      () => {
        looks += 1;
        quietLooks += 1;
        noteNewData();
        if (!isTimeUp()) {
          wait();
          return;
        }
        callOff = afterNewInput(() => {
          noteNewData();
          if (isTimeUp()) {
            letGo();
          } else {
            wait();
          }
        });
      },
      left > 0 ? Math.min(stepMs, left) : stepMs,
    );
  };

  child.once("exit", () => {
    received = bytesRead(child.stdout) + bytesRead(child.stderr);
    exitedAt = performance.now();
    wait();
  });
  child.once("close", () => {
    if (over) {
      return;
    }
    over = true;
    clearTimeout(timer);
    callOff?.();
    onEnd("ended");
  });
  return {
    hurry() {
      lastLook = Math.min(lastLook, looks + LOOKS_WHEN_HURRIED);
    },
  };
}

/** execFile's callback, for output read as text. */
export type ExecDone = (
  error: ExecFileException | null,
  stdout: string,
  stderr: string,
) => void;

export interface WholeRunOptions {
  /** Starts the program once, with execFile and `done` as its callback. */
  readonly start: (done: ExecDone) => ChildProcess;
  /** Stops a program that is still running, and what it started. */
  readonly stop: (child: ChildProcess) => void;
  /** For all the tries together. */
  readonly timeoutMs: number;
  /** Default CLOSE_GRACE_MS. */
  readonly graceMs?: number;
}

export type WholeRun =
  /** The program ended and all of its output arrived. */
  | {
      readonly kind: "finished";
      readonly error: ExecFileException | null;
      readonly stdout: string;
      readonly stderr: string;
      /** True when the time ran out before the end. */
      readonly timedOut: boolean;
    }
  /** No try gave its whole output. */
  | { readonly kind: "unfinished"; readonly timedOut: boolean };

/** One try. Always settles, at the latest a while after `timeoutMs`. */
function runOnce(
  { start, stop, graceMs }: WholeRunOptions,
  timeoutMs: number,
): Promise<WholeRun> {
  return new Promise((resolve) => {
    let settled = false;
    let timedOut = false;
    let timer: NodeJS.Timeout | undefined;
    let callOff: (() => void) | undefined;

    const settle = (result: WholeRun): void => {
      if (settled) {
        return;
      }
      settled = true;
      clearTimeout(timer);
      callOff?.();
      resolve(result);
    };

    const child = start((error, stdout, stderr) => {
      settle({ kind: "finished", error, stdout, stderr, timedOut });
    });
    const watch = watchOutputEnd(
      child,
      (end) => {
        // execFile answers as if all were well, so this must be first.
        if (end === "let-go") {
          settle({ kind: "unfinished", timedOut });
        }
      },
      graceMs,
    );

    // The last resort, for a program whose end is never reported.
    const giveUp = (): void => {
      callOff = afterNewInput(() => {
        settle({ kind: "unfinished", timedOut: true });
        child.stdin?.destroy();
        child.stdout?.destroy();
        child.stderr?.destroy();
        child.unref();
      });
    };
    timer = setTimeout(() => {
      timedOut = true;
      // Once it has exited its process ID may be reused.
      if (child.exitCode === null && child.signalCode === null) {
        stop(child);
      }
      // The answer is a time-out by now, so it must not take much longer.
      watch.hurry();
      timer = setTimeout(giveUp, STOP_COMMAND_TIMEOUT_MS + CLOSE_GRACE_MS);
    }, timeoutMs);
  });
}

/**
 * Runs a program and gives its output only when all of it arrived. When the
 * output does not end, the program is run again, up to OUTPUT_TRIES times in
 * all, so use this only for commands that are safe to repeat. Rejects when
 * `start` throws.
 */
export async function runToWholeOutput(
  options: WholeRunOptions,
): Promise<WholeRun> {
  const deadline = performance.now() + options.timeoutMs;
  let left = options.timeoutMs;
  for (let attempt = 1; ; attempt += 1) {
    const result = await runOnce(options, left);
    if (result.kind === "finished" || attempt === OUTPUT_TRIES) {
      return result;
    }
    left = deadline - performance.now();
    if (result.timedOut || left <= 0) {
      return { kind: "unfinished", timedOut: true };
    }
  }
}
