import { expectLinearTime } from "@tulis/testkit";
import { describe, it } from "vitest";
import type { CodeBlock } from "./find-code-blocks.js";
import { hasNoLanguage } from "./no-language.js";

function block(value: string): CodeBlock {
  return {
    fence: "backticks",
    lang: undefined,
    value,
    range: { start: 0, end: value.length },
    before: undefined,
  };
}

/** `piece` repeated and cut to `size` characters, always whole pieces. */
function repeated(piece: string, size: number): string {
  return piece.repeat(Math.max(1, Math.floor(size / piece.length)));
}

function prepare(
  build: (size: number) => string,
): (size: number) => () => unknown {
  return (size: number) => {
    const target = block(build(size));
    return () => hasNoLanguage(target);
  };
}

// Alone on a Mac every size takes well under 1 ms, so the floor (10 ms) and
// the limits (30 and 50 ms) leave room for a busy machine or a slow CI runner.
// The sizes stay under the 20,000 character cap, so every rule runs.
function expectLinear(build: (size: number) => string): void {
  expectLinearTime({
    prepare: prepare(build),
    probe: { size: 10000, limitMs: 50 },
    sizes: [1000, 4000, 16000],
    smallLimitMs: 30,
    largeLimitMs: 50,
    slack: 4,
    floorMs: 10,
  });
}

describe("hasNoLanguage is bounded on hostile input", () => {
  it("one long line of underscores", { timeout: 30_000 }, () => {
    expectLinear((size) => "_".repeat(size));
  });

  it("a long run of a. pairs", { timeout: 30_000 }, () => {
    expectLinear((size) => repeated("a.", size));
  });

  it("a long run of a. pairs as host lines", { timeout: 30_000 }, () => {
    expectLinear((size) => repeated("a.a.a.a.a.\n", size));
  });

  it("a long run of a. pairs ending in a call", { timeout: 30_000 }, () => {
    expectLinear((size) => repeated("a.", size) + "b(");
  });

  it("a long sentence of words", { timeout: 30_000 }, () => {
    expectLinear((size) => repeated("word ", size) + ".");
  });

  it("many opening angle brackets", { timeout: 30_000 }, () => {
    expectLinear((size) => repeated("<a ", size) + ".");
  });

  it("angle brackets that never close", { timeout: 30_000 }, () => {
    expectLinear((size) => "<" + repeated("a ", size));
  });

  it("many key lines and symbols", { timeout: 30_000 }, () => {
    expectLinear((size) => repeated("key: word word.\n", size));
  });

  it("many method calls", { timeout: 30_000 }, () => {
    expectLinear((size) => repeated("a.b.c.d.e.f.", size) + "g?");
  });

  it("many metric lines", { timeout: 30_000 }, () => {
    expectLinear((size) => repeated("a_b { x = 1 } 1 2\n", size));
  });

  it("metric names with no brace", { timeout: 30_000 }, () => {
    expectLinear((size) => repeated("a_b:c_d", size) + "\nx");
  });

  it("a metric brace that never closes", { timeout: 30_000 }, () => {
    expectLinear((size) => "a_b {" + repeated("x ", size) + "\na_b {");
  });

  it("many closing braces", { timeout: 30_000 }, () => {
    expectLinear((size) => "a_b {" + repeated("}", size) + "\na_b {}");
  });

  it("a long number tail", { timeout: 30_000 }, () => {
    expectLinear((size) => "a_b {} " + repeated("1 ", size) + "\na_b {}");
  });

  it("many host lines with ports", { timeout: 30_000 }, () => {
    expectLinear((size) => repeated("a.b.c:80\n", size));
  });

  it("a long line of colons", { timeout: 30_000 }, () => {
    expectLinear((size) => ":".repeat(size));
  });

  it("many status lines", { timeout: 30_000 }, () => {
    expectLinear((size) => repeated('kind/name "q" created\n', size));
  });

  it(
    "a status line with a long name and no status",
    { timeout: 30_000 },
    () => {
      expectLinear((size) => "a".repeat(size) + " x");
    },
  );

  it(
    "a status line with a quote that never closes",
    { timeout: 30_000 },
    () => {
      expectLinear((size) => 'a "' + repeated("b ", size));
    },
  );

  it("a long error line", { timeout: 30_000 }, () => {
    expectLinear((size) => repeated("is forbiddenx ", size));
  });

  it("many lines of box characters", { timeout: 30_000 }, () => {
    expectLinear((size) => repeated("│ x\n", size));
  });

  it("many lines of numbers", { timeout: 30_000 }, () => {
    expectLinear((size) => repeated("1, 2, 3\n", size) + "x");
  });

  it("a long run of spaces and blank lines", { timeout: 30_000 }, () => {
    expectLinear((size) => repeated(" \n", size) + "x");
  });
});
