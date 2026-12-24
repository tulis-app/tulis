import { createContext, Script } from "node:vm";

export type TimeLimited<T> =
  | { readonly kind: "done"; readonly value: T }
  | { readonly kind: "time-limit" };

// Node can stop code after a time limit only when it runs from a script. The
// script text is this constant: nothing from a doc ever becomes code.
const CALL_RUN = new Script("run()");

const TIMED_OUT = "ERR_SCRIPT_EXECUTION_TIMEOUT";

// The error comes from the other context, so it is not an instance of this
// context's Error.
function isTimeout(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    error.code === TIMED_OUT
  );
}

/**
 * Calls `run` on this thread and stops it after `timeLimitMs` (an integer of 1
 * or more), for work that a crafted doc could make very slow. Only synchronous
 * code is stopped, and a stopped `run` skips its `finally` blocks, so it must
 * not change anything that outlives it. Errors that `run` throws come out
 * unchanged.
 */
export function runWithTimeLimit<T>(
  run: () => T,
  timeLimitMs: number,
): TimeLimited<T> {
  const finished: { result?: TimeLimited<T> } = {};
  const context = createContext({
    run: () => {
      finished.result = { kind: "done", value: run() };
    },
  });
  try {
    // displayErrors would add this script's line to the stack of run's errors.
    CALL_RUN.runInContext(context, {
      timeout: timeLimitMs,
      displayErrors: false,
    });
  } catch (error) {
    if (isTimeout(error)) {
      return { kind: "time-limit" };
    }
    throw error;
  }
  return finished.result ?? { kind: "time-limit" };
}
