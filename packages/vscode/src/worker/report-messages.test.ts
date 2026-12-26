import { describe, expect, it } from "vitest";
import {
  MAX_REPORT_BLOCKS,
  MAX_REPORT_PARTS,
  parseReportOutcome,
  type ReportBlock,
} from "./report-messages.js";
import { CUT_NOTE, fitReport } from "./report-builder.js";

const BLOB = "a".repeat(40);
const example = { file: "docs/a.md", line: 1, blob: BLOB };
const paragraph = (...parts: unknown[]) => ({ kind: "paragraph", parts });
const report = (...blocks: unknown[]) => ({ kind: "report", blocks });
const many = <T>(count: number, item: T): T[] =>
  Array.from({ length: count }, () => item);

describe("parseReportOutcome", () => {
  it("accepts every kind of block and part", () => {
    const value = report(
      { kind: "heading", level: 3, parts: [{ text: "a".repeat(1_000) }] },
      paragraph({ code: "x" }, { example }),
      { kind: "list", items: [[{ text: "a" }], []] },
      { kind: "table", header: [[{ text: "h" }]], rows: [[[]]] },
    );
    expect(parseReportOutcome(value)).toStrictEqual(value);
  });

  it("accepts a failure", () => {
    const value = {
      kind: "failed",
      problem: "folder-gone",
      errorName: undefined,
    };
    expect(parseReportOutcome(value)).toStrictEqual(value);
  });

  it("drops anything extra", () => {
    const value = report({ ...paragraph({ text: "a", more: 1 }), more: 1 });
    expect(parseReportOutcome(value)).toStrictEqual(
      report(paragraph({ text: "a" })),
    );
  });

  it.each<[string, unknown]>([
    ["no kind", {}],
    ["no blocks", { kind: "report" }],
    ["a long text", report(paragraph({ text: "a".repeat(1_001) }))],
    ["long code", report(paragraph({ code: "a".repeat(1_001) }))],
    ["a text that is none", report(paragraph({ text: 1 }))],
    ["an unknown part", report(paragraph({ html: "<b>" }))],
    ["an unknown block", report({ kind: "html", parts: [] })],
    ["a bad level", report({ kind: "heading", level: 4, parts: [] })],
    ["no path", report(paragraph({ example: { ...example, file: "" } }))],
    ["line 0", report(paragraph({ example: { ...example, line: 0 } }))],
    ["a bad blob", report(paragraph({ example: { ...example, blob: "x" } }))],
    ["no blob", report(paragraph({ example: { file: "a", line: 1 } }))],
    ["a short row", report({ kind: "table", header: [[], []], rows: [[[]]] })],
    [
      "too many columns",
      report({ kind: "table", header: many(11, []), rows: [] }),
    ],
    ["too many blocks", report(...many(MAX_REPORT_BLOCKS + 1, paragraph()))],
    [
      "too many parts in all",
      report(
        paragraph(...many(MAX_REPORT_PARTS, { text: "" })),
        paragraph({ text: "" }),
      ),
    ],
    [
      "too many rows without parts",
      report(
        { kind: "table", header: [], rows: many(50_000, []) },
        { kind: "list", items: [[]] },
      ),
    ],
  ])("refuses %s", (_name, value) => {
    expect(parseReportOutcome(value)).toBeUndefined();
  });
});

describe("fitReport", () => {
  const table = (rows: number, cellParts = 1): ReportBlock => ({
    kind: "table",
    header: [[{ text: "h" }]],
    rows: Array.from({ length: rows }, (_, row) => [
      many(cellParts, { text: String(row) }),
    ]),
  });
  const note = { kind: "paragraph", parts: [{ text: CUT_NOTE }] };
  const text: ReportBlock = { kind: "paragraph", parts: [{ text: "a" }] };
  const accepted = (blocks: ReportBlock[]) => {
    const value = { kind: "report", blocks };
    expect(parseReportOutcome(value)).toStrictEqual(value);
  };

  it("leaves a report that fits", () => {
    const blocks = [text, table(3)];
    expect(fitReport(blocks)).toEqual(blocks);
  });

  it("cuts whole rows from the end, and says so", () => {
    const blocks = fitReport([table(30_000), table(30_000), text]);
    accepted(blocks);
    expect(blocks.at(-1)).toEqual(note);
    expect(blocks.at(-2)).toEqual(text);
    expect(
      blocks.map((block) => block.kind === "table" && block.rows.length),
    ).toEqual([30_000, 19_996, false, false]);
  });

  it("takes out a table that has no row left", () => {
    const blocks = fitReport([text, table(5, 10_000), table(1, 10)]);
    accepted(blocks);
    expect(blocks.map((block) => block.kind)).toEqual([
      "paragraph",
      "table",
      "paragraph",
    ]);
  });

  it("cuts blocks when there is no table to shorten", () => {
    const blocks = fitReport(many(3_000, text));
    accepted(blocks);
    expect(blocks).toHaveLength(MAX_REPORT_BLOCKS);
    expect(blocks.at(-1)).toEqual(note);
  });
});
