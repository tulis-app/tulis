import { stripVTControlCharacters } from "node:util";
import { describe, expect, it } from "vitest";
import type { CliStream } from "./cli-io.js";
import { PLAIN_STYLE, styleFor, usesColour, type Style } from "./style.js";

const ESC = String.fromCodePoint(0x1b);

function stream(isTTY?: boolean): CliStream {
  const write = () => true;
  return isTTY === undefined ? { write } : { write, isTTY };
}

const TERMINAL = stream(true);

/** Every painter with the codes it opens and closes with. */
const CODES: readonly (readonly [keyof Style, number, number])[] = [
  ["bold", 1, 22],
  ["dim", 2, 22],
  ["accent", 36, 39],
  ["added", 32, 39],
  ["removed", 31, 39],
];

describe("usesColour", () => {
  it.each<[string, CliStream, NodeJS.ProcessEnv, boolean]>([
    ["a terminal and an empty environment", TERMINAL, {}, true],
    ["a stream that is not a terminal", stream(false), {}, false],
    ["a stream that does not say", stream(), {}, false],
    ["NO_COLOR set", TERMINAL, { NO_COLOR: "1" }, false],
    ["NO_COLOR set to 0", TERMINAL, { NO_COLOR: "0" }, false],
    ["NO_COLOR empty", TERMINAL, { NO_COLOR: "" }, true],
    ["CI set", TERMINAL, { CI: "true" }, false],
    ["CI set to false", TERMINAL, { CI: "false" }, false],
    ["CI empty", TERMINAL, { CI: "" }, true],
    ["GITHUB_ACTIONS true", TERMINAL, { GITHUB_ACTIONS: "true" }, false],
    ["GITHUB_ACTIONS false", TERMINAL, { GITHUB_ACTIONS: "false" }, true],
    ["TERM dumb", TERMINAL, { TERM: "dumb" }, false],
    ["another TERM", TERMINAL, { TERM: "xterm-256color" }, true],
    ["FORCE_COLOR on a pipe", stream(false), { FORCE_COLOR: "1" }, false],
    ["FORCE_COLOR 0 on a terminal", TERMINAL, { FORCE_COLOR: "0" }, true],
  ])("%s", (_name, target, env, expected) => {
    expect(usesColour(target, env)).toBe(expected);
  });

  it("judges each stream alone", () => {
    expect(usesColour(stream(false), {})).toBe(false);
    expect(usesColour(stream(true), {})).toBe(true);
  });
});

describe("styleFor", () => {
  it.each(CODES)("paints %s with its codes", (name, open, close) => {
    const painted = styleFor(TERMINAL, {})[name]("Title case");
    expect(painted).toBe(
      `${ESC}[${String(open)}mTitle case${ESC}[${String(close)}m`,
    );
    expect(stripVTControlCharacters(painted)).toBe("Title case");
  });

  it.each(CODES)("keeps an empty string empty with %s", (name) => {
    expect(styleFor(TERMINAL, {})[name]("")).toBe("");
    expect(PLAIN_STYLE[name]("")).toBe("");
  });

  it.each(CODES)("gives plain %s text when colour is off", (name) => {
    expect(styleFor(stream(false), {})[name]("text")).toBe("text");
    expect(styleFor(stream(false), { FORCE_COLOR: "1" })[name]("text")).toBe(
      "text",
    );
    expect(
      styleFor(TERMINAL, { NO_COLOR: "1", FORCE_COLOR: "1" })[name]("text"),
    ).toBe("text");
  });
});

describe("PLAIN_STYLE", () => {
  it.each(CODES)("gives %s text back unchanged", (name) => {
    expect(PLAIN_STYLE[name]("  two words ")).toBe("  two words ");
  });
});
