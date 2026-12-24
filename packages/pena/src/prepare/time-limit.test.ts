import { describe, expect, it } from "vitest";
import { parseMarkdown } from "../markdown/parse-markdown.js";
import { runWithTimeLimit } from "./time-limit.js";

// Far longer than the quick calls below need, also on a busy machine.
const AMPLE_MS = 10_000;
const SHORT_MS = 50;

function loopForever(): never {
  for (;;) {
    // Stopped only by the time limit.
  }
}

/** The error `run` throws, with its stack as thrown. */
function thrownBy(run: () => unknown): unknown {
  try {
    run();
  } catch (error) {
    return error;
  }
  throw new Error("expected an error");
}

describe("runWithTimeLimit", () => {
  it("returns the value of run, also an undefined one", () => {
    const value = { words: ["a"] };
    const result = runWithTimeLimit(() => value, AMPLE_MS);
    expect(result).toEqual({ kind: "done", value });
    expect(result.kind === "done" && result.value).toBe(value);
    expect(runWithTimeLimit(() => undefined, AMPLE_MS)).toEqual({
      kind: "done",
      value: undefined,
    });
  });

  it("passes on an error of run unchanged", () => {
    const failure = new RangeError("broken");
    const stack = failure.stack;
    const thrown = thrownBy(() =>
      runWithTimeLimit(() => {
        throw failure;
      }, AMPLE_MS),
    );
    expect(thrown).toBe(failure);
    expect(failure.stack).toBe(stack);
  });

  it("passes on a thrown value that is not an error", () => {
    for (const value of ["text", null, undefined]) {
      const thrown = thrownBy(() =>
        runWithTimeLimit(() => {
          // eslint-disable-next-line @typescript-eslint/only-throw-error
          throw value;
        }, AMPLE_MS),
      );
      expect(thrown).toBe(value);
    }
  });

  it("stops a loop that never ends", () => {
    expect(runWithTimeLimit(loopForever, SHORT_MS)).toEqual({
      kind: "time-limit",
    });
  });

  it("works again after a stop, and so does the parser", () => {
    const text = "# Title\n\n:::note\nSome text.\n:::\n";
    const before = parseMarkdown(text, "markdown");
    runWithTimeLimit(() => {
      for (;;) parseMarkdown(text, "markdown");
    }, SHORT_MS);
    expect(runWithTimeLimit(() => 1, AMPLE_MS)).toEqual({
      kind: "done",
      value: 1,
    });
    expect(parseMarkdown(text, "markdown")).toEqual(before);
  });
});
