import { describe, expect, it } from "vitest";
import type { CliIo } from "./cli-io.js";
import {
  breakLogCommands,
  escapeLogCommandsInJson,
  inGitHubActions,
  withSafeStderr,
} from "./workflow-log.js";

const NEXT_LINE = String.fromCodePoint(0x85);
const WIDE_SPACE = String.fromCodePoint(0x3000);

describe("breakLogCommands", () => {
  it("breaks the old form anywhere in a line, every time", () => {
    expect(breakLogCommands("a ##[error]b ##[group]c")).toBe(
      "a ## [error]b ## [group]c",
    );
    expect(breakLogCommands("###[x]")).toBe("### [x]");
  });

  it("breaks two colons at the start of any line, after white space", () => {
    for (const space of ["", "   ", "\t", NEXT_LINE, WIDE_SPACE]) {
      expect(breakLogCommands(`${space}::error::x`)).toBe(
        `${space}: :error::x`,
      );
    }
    expect(breakLogCommands("a\n::b::\r\n  ::c::\r::d::")).toBe(
      "a\n: :b::\r\n  : :c::\r: :d::",
    );
    expect(breakLogCommands(":::note")).toBe(": ::note");
  });

  it("leaves everything else alone", () => {
    for (const text of ["a ::error::b", ": : x", "# [x] ## ]", "", "\n\n"]) {
      expect(breakLogCommands(text)).toBe(text);
    }
  });

  it("stays fast on many blank lines and long runs of space", () => {
    const text = `${"\n".repeat(100_000)}${" ".repeat(100_000)}x`;
    const started = performance.now();
    expect(breakLogCommands(text)).toBe(text);
    expect(performance.now() - started).toBeLessThan(1000);
  });
});

describe("escapeLogCommandsInJson", () => {
  it("writes the same value without the old form", () => {
    const value = { "##[k]": 'a\\##[b] "##[" ###[c]' };
    const json = escapeLogCommandsInJson(JSON.stringify(value));
    expect(json).not.toContain("##[");
    expect(JSON.parse(json)).toEqual(value);
  });
});

describe("withSafeStderr", () => {
  function io(actions: string | undefined, written: string[]): CliIo {
    return {
      cwd: ".",
      env: actions === undefined ? {} : { GITHUB_ACTIONS: actions },
      stdout: { write: (text) => written.push(text) },
      stderr: { isTTY: true, write: (text) => written.push(text) },
    };
  }

  it("changes stderr only in GitHub Actions", () => {
    for (const actions of [undefined, "", "false"]) {
      const plain = io(actions, []);
      expect(withSafeStderr(plain)).toBe(plain);
      expect(inGitHubActions(plain.env)).toBe(false);
    }
    const written: string[] = [];
    const safe = withSafeStderr(io("true", written));
    safe.stderr.write("::a::\n");
    safe.stdout.write("::b::\n");
    expect(written).toEqual([": :a::\n", "::b::\n"]);
    expect(safe.stderr.isTTY).toBe(true);
  });
});
