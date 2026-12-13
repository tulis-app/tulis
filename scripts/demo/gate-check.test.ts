import { describe, expect, it } from "vitest";
import { checkGate2 } from "./gate-check.ts";

const evidence = [{ file: "doc/a.md", line: 3, text: "Log in." }];

function wordFlag(overrides: Record<string, unknown> = {}): unknown {
  return {
    checkId: "term.login.verb",
    found: "login",
    expected: "log in",
    counts: { "log in": 8 },
    evidence,
    ...overrides,
  };
}

function rewriteFlag(overrides: Record<string, unknown> = {}): unknown {
  return wordFlag({
    checkId: "template.rewrite",
    suggestion: "To begin, log in.",
    ...overrides,
  });
}

describe("checkGate2", () => {
  it("passes with flags that have counts and examples, and one good rewrite", () => {
    expect(checkGate2({ flags: [wordFlag(), rewriteFlag()] })).toEqual({
      passed: true,
      flags: 2,
      rewrites: 1,
      problems: [],
    });
  });

  it("fails when there are no flags", () => {
    const result = checkGate2({ flags: [] });
    expect(result.passed).toBe(false);
    expect(result.flags).toBe(0);
    expect(result.problems).toContain("No place was flagged on the demo page.");
  });

  it("fails when a flag has empty counts", () => {
    const result = checkGate2({
      flags: [wordFlag({ counts: {} }), rewriteFlag()],
    });
    expect(result.passed).toBe(false);
    expect(result.problems).toEqual(["A flag has no counts from the docs."]);
  });

  it("fails when a flag has no counts at all", () => {
    const result = checkGate2({
      flags: [wordFlag({ counts: undefined }), rewriteFlag()],
    });
    expect(result.problems).toEqual(["A flag has no counts from the docs."]);
  });

  it("fails when a flag has no evidence", () => {
    const result = checkGate2({
      flags: [wordFlag({ evidence: [] }), rewriteFlag()],
    });
    expect(result.passed).toBe(false);
    expect(result.problems).toEqual([
      "A flag has no example lines from the docs.",
    ]);
  });

  it("fails when there is no rewrite flag", () => {
    const result = checkGate2({ flags: [wordFlag()] });
    expect(result.passed).toBe(false);
    expect(result.rewrites).toBe(0);
    expect(result.problems).toHaveLength(1);
    expect(result.problems[0]).toContain("rewrite suggestion");
  });

  it("fails when the rewrite has an empty suggestion", () => {
    for (const suggestion of ["", "   ", undefined, 7]) {
      const result = checkGate2({
        flags: [wordFlag(), rewriteFlag({ suggestion })],
      });
      expect(result.passed).toBe(false);
      expect(result.rewrites).toBe(1);
    }
  });

  it("fails when the rewrite has no evidence", () => {
    const result = checkGate2({
      flags: [wordFlag(), rewriteFlag({ evidence: [] })],
    });
    expect(result.passed).toBe(false);
  });

  it("passes when one of two rewrites is good", () => {
    const result = checkGate2({
      flags: [rewriteFlag({ suggestion: "" }), rewriteFlag()],
    });
    expect(result.passed).toBe(true);
    expect(result.rewrites).toBe(2);
  });

  it("adds one problem line per failed rule", () => {
    const result = checkGate2({
      flags: [{ checkId: "term.x", counts: {}, evidence: [] }],
    });
    expect(result.problems).toHaveLength(3);
  });

  it.each([
    ["null", null],
    ["undefined", undefined],
    ["a string", "flags"],
    ["a number", 3],
    ["an array", []],
    ["flags missing", {}],
    ["flags a string", { flags: "many" }],
    ["flags an object", { flags: { a: 1 } }],
  ])("reports a problem for %s without throwing", (_name, input) => {
    const result = checkGate2(input);
    expect(result.passed).toBe(false);
    expect(result.flags).toBe(0);
    expect(result.problems.length).toBeGreaterThan(0);
  });

  it("does not throw when counts or evidence have the wrong shape", () => {
    const result = checkGate2({
      flags: [
        wordFlag({ counts: ["a"], evidence: "text" }),
        null,
        "flag",
        rewriteFlag({ counts: null, evidence: { length: 3 } }),
      ],
    });
    expect(result.passed).toBe(false);
    expect(result.flags).toBe(4);
    expect(result.problems.length).toBeGreaterThanOrEqual(3);
  });
});
