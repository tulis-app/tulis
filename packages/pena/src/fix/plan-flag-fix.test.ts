import { describe, expect, it } from "vitest";
import {
  flagOf,
  outcomeOf,
  rewriteOf,
  wordFlag,
} from "../test-support/fix-fixtures.js";
import { applyFixEdits } from "./apply-fix-edits.js";
import { planFlagFix } from "./plan-flag-fix.js";
import { planPageFixes } from "./plan-page-fixes.js";

const BOM = String.fromCodePoint(0xfeff);
const PROMPT = "code.shell-prompt";

/** The start and end of the first `needle` in `text`. */
function rangeOf(text: string, needle: string): [number, number] {
  const start = text.indexOf(needle);
  expect(start).toBeGreaterThanOrEqual(0);
  return [start, start + needle.length];
}

describe("planFlagFix", () => {
  it("replaces the words of a word flag", () => {
    const text = "Please log in now.\n";
    const [start, end] = rangeOf(text, "log in");
    expect(planFlagFix(wordFlag(start, end, "sign in"), text)).toEqual([
      { range: { start, end }, text: "sign in", checkId: "term.sign-in" },
    ]);
  });

  it("replaces the sentence of a rewrite", () => {
    const text = "Intro.\n\nSave the file now.\n";
    const [start, end] = rangeOf(text, "Save the file now.");
    const rewrite = rewriteOf(
      start,
      end,
      "Save the file now.",
      "Now save the file.",
    );
    expect(planFlagFix(rewrite, text)).toEqual([
      {
        range: { start, end },
        text: "Now save the file.",
        checkId: "template.rewrite",
      },
    ]);
  });

  it("adds the full stop a step is missing", () => {
    const text = "1. Click Save\n";
    const [start, end] = rangeOf(text, "Click Save");
    const flag = flagOf(
      "procedure.step-end-punct",
      "none",
      "period",
      start,
      end,
    );
    expect(planFlagFix(flag, text)).toEqual([
      {
        range: { start: end, end },
        text: ".",
        checkId: "procedure.step-end-punct",
      },
    ]);
  });

  it("gives every edit of a code block fix, in page order", () => {
    const text = "```sh\n$ a\n$ b\n```\n";
    const [start, end] = rangeOf(text, "```sh\n$ a\n$ b\n```");
    const flag = flagOf(PROMPT, "dollar", "none", start, end);
    const edits = planFlagFix(flag, text) ?? [];
    expect(edits.map((edit) => edit.range.start)).toEqual([6, 10]);
    expect(applyFixEdits(text, edits)).toBe("```sh\na\nb\n```\n");
  });

  it("is undefined when there is no safe fix", () => {
    const text = "## A Heading\n";
    const flag = flagOf("heading.case.h2plus", "title", "sentence", 3, 12);
    expect(planFlagFix(flag, text)).toBeUndefined();
  });

  it("is undefined when the page already says the suggestion", () => {
    const text = "Please sign in.\n";
    const [start, end] = rangeOf(text, "sign in");
    expect(planFlagFix(wordFlag(start, end, "sign in"), text)).toBeUndefined();
  });

  it("is undefined when the range is outside the page", () => {
    expect(planFlagFix(wordFlag(0, 99, "x"), "short\n")).toBeUndefined();
  });

  it("counts offsets from after a BOM", () => {
    const text = `${BOM}log in here.\n`;
    expect(planFlagFix(wordFlag(0, 6, "sign in"), text)).toEqual([
      {
        range: { start: 0, end: 6 },
        text: "sign in",
        checkId: "term.sign-in",
      },
    ]);
  });

  it("finds the sentence of a rewrite after a BOM", () => {
    const text = `${BOM}Save it now.\n`;
    const rewrite = rewriteOf(0, 12, "Save it now.", "Now save it.");
    const edits = planFlagFix(rewrite, text) ?? [];
    expect(edits.map((edit) => edit.range)).toEqual([{ start: 0, end: 12 }]);
    expect(applyFixEdits(text, edits)).toBe(`${BOM}Now save it.\n`);
  });

  it("fixes each of two overlapping flags on its own", () => {
    const text = "log in now";
    const first = wordFlag(0, 6, "sign in");
    const second = wordFlag(4, 10, "at once", "term.at-once");
    const page = planPageFixes(
      { outcome: outcomeOf([first, second]), rewrites: [] },
      text,
    );
    expect(page.fixed).toBe(1);
    expect(applyFixEdits(text, planFlagFix(first, text) ?? [])).toBe(
      "sign in now",
    );
    expect(applyFixEdits(text, planFlagFix(second, text) ?? [])).toBe(
      "log at once",
    );
  });
});
