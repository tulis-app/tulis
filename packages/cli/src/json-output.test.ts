import { describe, expect, it } from "vitest";
import type { CommandInput } from "./commands/command-input.js";
import {
  FAILED_EXIT_CODE,
  OUTPUT_SCHEMA_VERSION,
  asksForJson,
  elapsedSince,
  failWithJson,
  printJson,
  printJsonError,
  writeJsonText,
} from "./json-output.js";
import { capture, type Captured } from "./test-support.js";
import { readCliVersion } from "./version.js";

const ACTIONS = { GITHUB_ACTIONS: "true" };

function inputFor(run: Captured): CommandInput {
  return {
    io: run.io,
    now: () => new Date(0),
    startedAt: performance.now(),
    command: "stats",
    json: true,
    collected: [],
  };
}

function withoutElapsed(text: string): unknown {
  const value: unknown = JSON.parse(text);
  if (
    typeof value !== "object" ||
    value === null ||
    !("elapsedMs" in value) ||
    typeof value.elapsedMs !== "number"
  ) {
    throw new Error("expected elapsedMs");
  }
  return { ...value, elapsedMs: undefined };
}

const HEAD = {
  schemaVersion: OUTPUT_SCHEMA_VERSION,
  tulisVersion: readCliVersion(),
};

describe("the JSON output helpers", () => {
  it("prints the shared fields before the command's own, on stdout only", () => {
    const run = capture(".", { env: {} });
    printJson(inputFor(run), ["careful"], { status: "none" });
    expect(run.stderr()).toBe("");
    expect(run.stdout().endsWith("}\n")).toBe(true);
    expect(withoutElapsed(run.stdout())).toEqual({
      ...HEAD,
      command: "stats",
      warnings: ["careful"],
      status: "none",
    });
    const keys: string[] = [];
    JSON.parse(run.stdout(), (key, value: unknown) => {
      keys.push(key);
      return value;
    });
    expect(keys.filter((key) => key !== "" && key !== "0")).toEqual([
      "schemaVersion",
      "tulisVersion",
      "command",
      "elapsedMs",
      "warnings",
      "status",
    ]);
  });

  it("prints an error object, with a null command when none is known", () => {
    const run = capture(".", { env: {} });
    printJsonError(run.io, null, { code: "usage", message: "No." });
    expect(run.stderr()).toBe("");
    expect(JSON.parse(run.stdout())).toEqual({
      ...HEAD,
      command: null,
      warnings: [],
      error: { code: "usage", message: "No." },
    });
  });

  it("fails with the warnings and then the sentence on stderr", () => {
    const run = capture(".", { env: {} });
    const error = { code: "not-saved", message: "Not saved." } as const;
    expect(failWithJson(inputFor(run), error, ["first", "second"])).toBe(
      FAILED_EXIT_CODE,
    );
    expect(FAILED_EXIT_CODE).toBe(2);
    expect(run.stderr()).toBe("first\nsecond\nNot saved.\n");
    expect(JSON.parse(run.stdout())).toEqual({
      ...HEAD,
      command: "stats",
      warnings: ["first", "second"],
      error,
    });
  });

  it("escapes log commands only in GitHub Actions, keeping the value", () => {
    const json = `${JSON.stringify({ name: "##[error]x" })}\n`;
    const plain = capture(".", { env: {} });
    writeJsonText(plain.io, json);
    expect(plain.stdout()).toBe(json);
    const actions = capture(".", { env: ACTIONS });
    writeJsonText(actions.io, json);
    expect(actions.stdout()).not.toContain("##[");
    expect(JSON.parse(actions.stdout())).toEqual({ name: "##[error]x" });
  });

  it("counts whole milliseconds", () => {
    const elapsed = elapsedSince(performance.now() - 100);
    expect(Number.isInteger(elapsed)).toBe(true);
    expect(elapsed).toBeGreaterThanOrEqual(99);
  });

  it.each<[readonly string[], boolean]>([
    [[], false],
    [["stats"], false],
    [["stats", "--format", "json"], true],
    [["stats", "--format=json"], true],
    [["--format", "json", "stats"], true],
    [["stats", "--format", "text"], false],
    [["stats", "--format"], false],
    [["stats", "--format="], false],
    [["stats", "json"], false],
    [["stats", "--format=jsonl"], false],
    [["stats", "--format", "json", "--format", "text"], false],
    [["stats", "--format=text", "--format=json"], true],
    [["stats", "--format=json", "--format", "github"], false],
    [["stats", "--format=json", "--format=text"], false],
    [["dismiss", "--", "--format", "json"], false],
    [["dismiss", "--format", "json", "--", "--format", "text"], true],
  ])("reads %j as asking for JSON: %s", (args, expected) => {
    expect(asksForJson(args)).toBe(expected);
  });
});
