import { describe, expect, it } from "vitest";
import {
  MAX_PAGE_BLOCKS,
  parseFromReport,
  parseToReport,
} from "./page-messages.js";

const example = { index: 0, label: "a.md line 1", path: "docs/a.md" };
const paragraph = (...parts: unknown[]) => ({ kind: "paragraph", parts });
const report = (...blocks: unknown[]) => ({
  kind: "report",
  folder: "file:///a",
  report: 1,
  blocks,
});
const many = <T>(count: number, item: T): T[] =>
  Array.from({ length: count }, () => item);

describe("parseToReport", () => {
  it("accepts a message and a report", () => {
    const message = { kind: "message", folder: "", text: "a" };
    expect(parseToReport(message)).toStrictEqual(message);
    const value = report(
      { kind: "heading", level: 1, parts: [{ text: "a" }] },
      paragraph({ code: "x" }, { example }),
      { kind: "list", items: [[{ text: "a" }]] },
      { kind: "table", header: [[]], rows: [[[]]] },
    );
    expect(parseToReport(value)).toStrictEqual(value);
  });

  it.each<[string, unknown]>([
    ["not an object", "report"],
    ["no folder", { kind: "message", text: "a" }],
    [
      "a long folder",
      { kind: "message", folder: "a".repeat(65_537), text: "a" },
    ],
    [
      "a long message",
      { kind: "message", folder: "", text: "a".repeat(1_001) },
    ],
    ["no number", { ...report(), report: "1" }],
    ["a long text", report(paragraph({ text: "a".repeat(1_001) }))],
    ["long code", report(paragraph({ code: "a".repeat(1_001) }))],
    ["a bad level", report({ kind: "heading", level: 4, parts: [] })],
    [
      "a long label",
      report(paragraph({ example: { ...example, label: "a".repeat(1_001) } })),
    ],
    [
      "too many columns",
      report({ kind: "table", header: many(11, []), rows: [] }),
    ],
    ["an unknown part", report(paragraph({ html: "a" }))],
    [
      "a bad example",
      report(paragraph({ example: { ...example, index: -1 } })),
    ],
    [
      "a long path",
      report(paragraph({ example: { ...example, path: "a".repeat(1_001) } })),
    ],
    ["a short row", report({ kind: "table", header: [[], []], rows: [[[]]] })],
    ["too many blocks", report(...many(MAX_PAGE_BLOCKS + 1, paragraph()))],
    [
      "too much in all",
      report(
        paragraph(...many(100_000, { text: "" })),
        paragraph({ text: "" }),
      ),
    ],
  ])("refuses %s", (_name, value) => {
    expect(parseToReport(value)).toBeUndefined();
  });
});

describe("parseFromReport", () => {
  it("accepts the two messages, without anything extra", () => {
    expect(parseFromReport({ kind: "ready", a: 1 })).toStrictEqual({
      kind: "ready",
    });
    expect(parseFromReport({ kind: "shown", report: 2, a: 1 })).toStrictEqual({
      kind: "shown",
      report: 2,
    });
    expect(parseFromReport({ kind: "shown", report: "2" })).toBeUndefined();
    expect(
      parseFromReport({ kind: "example", report: 1, example: 0, path: "/x" }),
    ).toStrictEqual({ kind: "example", report: 1, example: 0 });
  });

  it.each([
    undefined,
    {},
    { kind: "open", report: 1, example: 0 },
    { kind: "example", report: 1 },
    { kind: "example", report: -1, example: 0 },
    { kind: "example", report: 1, example: 0.5 },
    { kind: "example", report: "1", example: 0 },
  ])("refuses %j", (value) => {
    expect(parseFromReport(value)).toBeUndefined();
  });
});
