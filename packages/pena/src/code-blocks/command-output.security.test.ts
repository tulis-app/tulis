import { expectLinearTime } from "@tulis/testkit";
import { describe, expect, it } from "vitest";
import { isOutputBlock, mixesCommandsAndOutput } from "./command-output.js";
import type { CodeBlock } from "./find-code-blocks.js";

function block(value: string, lastLine?: string): CodeBlock {
  return {
    fence: "backticks",
    lang: undefined,
    value,
    range: { start: 0, end: value.length },
    before: lastLine === undefined ? undefined : { kind: "text", lastLine },
  };
}

const MEGABYTE = 1_000_000;

function timed(run: () => unknown): number {
  const started = performance.now();
  run();
  return performance.now() - started;
}

describe("command output checks on big input", () => {
  it("a 1 MB block of command lines", () => {
    const value = "$ x\n".repeat(MEGABYTE / 4);
    expect(timed(() => isOutputBlock(block(value)))).toBeLessThan(500);
  });

  it("a 1 MB block of continuation lines", () => {
    const value = "$ x \\\n" + "y \\\n".repeat(MEGABYTE / 4);
    expect(timed(() => isOutputBlock(block(value)))).toBeLessThan(500);
  });

  it("a 1 MB single line", () => {
    const line = "NAME ".repeat(MEGABYTE / 5);
    expect(timed(() => isOutputBlock(block(line)))).toBeLessThan(500);
    const spaced = "A" + " ".repeat(MEGABYTE);
    expect(
      timed(() => isOutputBlock(block(spaced + "\n" + spaced))),
    ).toBeLessThan(500);
    const key = "Name" + " ".repeat(MEGABYTE) + ":";
    expect(timed(() => isOutputBlock(block(key + "\n" + key)))).toBeLessThan(
      500,
    );
  });

  it("a 100,000 character lead-in line", () => {
    const lead = "output ".repeat(100_000 / 7);
    expect(timed(() => isOutputBlock(block("x", lead)))).toBeLessThan(500);
    const near = "outputs".repeat(100_000 / 7) + ":";
    expect(timed(() => isOutputBlock(block("x", near)))).toBeLessThan(500);
  });

  it("a 1 MB block of blank lines", () => {
    const value = "\n".repeat(MEGABYTE);
    expect(timed(() => isOutputBlock(block(value)))).toBeLessThan(500);
  });

  it("the time grows in step with the size", { timeout: 30_000 }, () => {
    expectLinearTime({
      prepare: (size: number) => {
        const value = "$ x \\\n  y\n# c\n\n".repeat(size) + "$ z\n";
        return () => mixesCommandsAndOutput(value);
      },
      probe: { size: 5000, limitMs: 100 },
      sizes: [1250, 2500, 5000],
      smallLimitMs: 100,
      largeLimitMs: 200,
      slack: 4,
      floorMs: 10,
    });
  });

  it("the whole check grows in step with the size", { timeout: 30_000 }, () => {
    expectLinearTime({
      prepare: (size: number) => {
        const block1 = block("$ x\n".repeat(size));
        return () => isOutputBlock(block1);
      },
      probe: { size: 100_000, limitMs: 250 },
      sizes: [25_000, 50_000, 100_000],
      smallLimitMs: 250,
      largeLimitMs: 400,
      slack: 4,
      floorMs: 10,
    });
  });
});
