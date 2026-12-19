import { describe, expect, it } from "vitest";
import type { WriterDecisions } from "./decisions-types.js";
import { sumDismissals } from "./sum-dismissals.js";

function writer(
  fileName: string,
  entries: readonly (readonly [check: string, count: number, last?: string])[],
): WriterDecisions {
  return {
    fileName,
    dismissals: entries.map(([check, count, last]) => ({
      check,
      count,
      last: last ?? "2026-01-01",
    })),
  };
}

describe("sumDismissals", () => {
  it("gives an empty map for no writers", () => {
    const totals = sumDismissals([]);
    expect(totals.size).toBe(0);
  });

  it("gives an empty map for a writer with no entries", () => {
    expect(sumDismissals([writer("a.yaml", [])]).size).toBe(0);
  });

  it("reads one writer", () => {
    const totals = sumDismissals([
      writer("a.yaml", [
        ["term.sign-in", 3],
        ["heading.end-punct", 1],
      ]),
    ]);
    expect(totals.get("term.sign-in")).toBe(3);
    expect(totals.get("heading.end-punct")).toBe(1);
    expect(totals.size).toBe(2);
  });

  it("sums the same check across writers and keeps other checks apart", () => {
    const totals = sumDismissals([
      writer("a.yaml", [
        ["term.sign-in", 3, "2026-02-01"],
        ["term.log-in.noun", 1],
      ]),
      writer("b.yaml", [
        ["term.sign-in", 4, "2020-01-01"],
        ["term.log-in.verb", 2],
      ]),
    ]);
    expect(totals.get("term.sign-in")).toBe(7);
    expect(totals.get("term.log-in.noun")).toBe(1);
    expect(totals.get("term.log-in.verb")).toBe(2);
    expect(totals.size).toBe(3);
  });

  it("returns a new map each time", () => {
    const writers = [writer("a.yaml", [["term.sign-in", 1]])];
    const first = sumDismissals(writers);
    expect(sumDismissals(writers)).not.toBe(first);
  });

  it("handles check IDs that are names on plain objects", () => {
    const totals = sumDismissals([
      writer("a.yaml", [
        ["__proto__", 2],
        ["constructor", 3],
        ["toString", 1],
      ]),
      writer("b.yaml", [["__proto__", 4]]),
    ]);
    expect(totals.get("__proto__")).toBe(6);
    expect(totals.get("constructor")).toBe(3);
    expect(totals.get("toString")).toBe(1);
    expect(totals.size).toBe(3);
    expect(Object.getPrototypeOf(totals)).toBe(Map.prototype);
  });

  it("adds the largest counts the reader allows without losing precision", () => {
    const writers = Array.from({ length: 500 }, (_, n) =>
      writer(`w${String(n)}.yaml`, [["term.sign-in", 1_000_000]]),
    );
    const total = sumDismissals(writers).get("term.sign-in");
    expect(total).toBe(500_000_000);
  });
});
