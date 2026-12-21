import { describe, expect, it } from "vitest";
import { applyFixEdits } from "./apply-fix-edits.js";
import type { FixEdit } from "./fix-model.js";

const BOM = String.fromCodePoint(0xfeff);

function edit(start: number, end: number, text: string): FixEdit {
  return { range: { start, end }, text, checkId: "term.x" };
}

describe("applyFixEdits", () => {
  it("keeps the byte order mark and shifts offsets past it", () => {
    expect(applyFixEdits(`${BOM}log in\n`, [edit(0, 6, "sign in")])).toBe(
      `${BOM}sign in\n`,
    );
  });

  it("keeps CRLF line endings outside the ranges", () => {
    const text = "a\r\nlog in\r\nb\r\n";
    expect(applyFixEdits(text, [edit(3, 9, "sign in")])).toBe(
      "a\r\nsign in\r\nb\r\n",
    );
  });

  it("applies several edits in one pass with the original offsets", () => {
    const text = "one two three";
    const out = applyFixEdits(text, [
      edit(0, 3, "1"),
      edit(4, 7, "two and more"),
      edit(8, 13, "3"),
    ]);
    expect(out).toBe("1 two and more 3");
  });

  it("sorts edits given out of order", () => {
    expect(applyFixEdits("ab cd", [edit(3, 5, "Y"), edit(0, 2, "X")])).toBe(
      "X Y",
    );
  });

  it("returns the text unchanged with no edits", () => {
    expect(applyFixEdits("same", [])).toBe("same");
  });

  it("throws RangeError for overlapping edits", () => {
    expect(() =>
      applyFixEdits("abcdef", [edit(0, 4, "x"), edit(3, 5, "y")]),
    ).toThrow(RangeError);
  });

  it("throws RangeError past the end of the page", () => {
    expect(() => applyFixEdits("abc", [edit(1, 9, "x")])).toThrow(RangeError);
    expect(() => applyFixEdits(`${BOM}abc`, [edit(1, 4, "x")])).toThrow(
      RangeError,
    );
  });

  it("throws RangeError for a negative or reversed range", () => {
    expect(() => applyFixEdits("abc", [edit(-1, 2, "x")])).toThrow(RangeError);
    expect(() => applyFixEdits("abc", [edit(2, 1, "x")])).toThrow(RangeError);
  });

  it("throws RangeError for a negative start on a page with a byte order mark", () => {
    // Without the check, -1 plus the shift of 1 would read as a valid offset.
    expect(() => applyFixEdits(`${BOM}abc`, [edit(-1, 2, "x")])).toThrow(
      RangeError,
    );
  });

  it("throws RangeError for a fractional offset", () => {
    expect(() => applyFixEdits("abcdef", [edit(1.5, 3, "x")])).toThrow(
      RangeError,
    );
  });
});
