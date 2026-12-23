import { stripVTControlCharacters } from "node:util";
import { describe, expect, it } from "vitest";
import {
  columnLines,
  labelledLines,
  type Cell,
  type Column,
} from "./layout.js";
import { styleFor } from "./style.js";

const STYLE = styleFor({ write: () => true, isTTY: true }, {});
const LEFT: Column = { align: "left" };
const RIGHT: Column = { align: "right" };

function cell(text: string, paint?: (text: string) => string): Cell {
  return paint === undefined ? { text } : { text, paint };
}

/** The rows of the example, painted or not. */
function exampleRows(painted: boolean) {
  const dim = painted ? STYLE.dim : undefined;
  const accent = painted ? STYLE.accent : undefined;
  return [
    { label: cell("You wrote", dim), values: [cell("Title case")] },
    {
      label: cell("House style", dim),
      values: [cell("Sentence case", accent)],
    },
    {
      label: cell("Examples", dim),
      values: [cell('a.md:6  "One"', dim), cell('b.md:9  "Two"', dim)],
    },
  ];
}

const EXAMPLE = [
  "    You wrote    Title case",
  "    House style  Sentence case",
  '    Examples     a.md:6  "One"',
  '                 b.md:9  "Two"',
];

describe("labelledLines", () => {
  it("puts every value in one column", () => {
    expect(labelledLines(exampleRows(false), { indent: 4 })).toEqual(EXAMPLE);
  });

  it("reads the same with the colour codes removed", () => {
    const lines = labelledLines(exampleRows(true), { indent: 4 });
    expect(lines).not.toEqual(EXAMPLE);
    expect(lines.map((line) => stripVTControlCharacters(line))).toEqual(
      EXAMPLE,
    );
  });

  it("indents by two spaces unless told otherwise", () => {
    const rows = [{ label: cell("A"), values: [cell("b")] }];
    expect(labelledLines(rows)).toEqual(["  A  b"]);
    expect(labelledLines(rows, { indent: 0 })).toEqual(["A  b"]);
  });

  it("takes labelWidth as a minimum", () => {
    const rows = [{ label: cell("Label"), values: [cell("x")] }];
    expect(labelledLines(rows, { labelWidth: 8 })).toEqual(["  Label     x"]);
    const longer = [...rows, { label: cell("A"), values: [cell("y")] }];
    expect(labelledLines(longer, { labelWidth: 2 })).toEqual([
      "  Label  x",
      "  A      y",
    ]);
  });

  it("leaves out a row with no values, whatever its label's length", () => {
    const rows = [
      { label: cell("A much longer label"), values: [] },
      { label: cell("A"), values: [cell("b")] },
    ];
    expect(labelledLines(rows)).toEqual(["  A  b"]);
  });

  it("counts width in code points", () => {
    const smile = String.fromCodePoint(0x1f600);
    const rows = [
      { label: cell(smile + smile), values: [cell("x")] },
      { label: cell("abc"), values: [cell("y")] },
    ];
    expect(labelledLines(rows)).toEqual([`  ${smile}${smile}   x`, "  abc  y"]);
  });

  it("never ends a line in spaces", () => {
    const rows = [
      { label: cell("Empty"), values: [cell("", STYLE.dim), cell("")] },
      { label: cell("Spaced"), values: [cell("value  ", STYLE.bold)] },
      { label: cell("Blank"), values: [cell("  ", STYLE.bold)] },
    ];
    expect(
      labelledLines(rows).map((line) => stripVTControlCharacters(line)),
    ).toEqual(["  Empty", "", "  Spaced  value", "  Blank"]);
  });

  it("keeps the spaces inside a line as they are", () => {
    const rows = [{ label: cell("A "), values: [cell("  b ")] }];
    expect(labelledLines(rows)).toEqual(["  A     b"]);
  });

  it("gives no lines for no rows", () => {
    expect(labelledLines([])).toEqual([]);
  });
});

describe("columnLines", () => {
  const texts = [
    ["Headings", "7", "ok"],
    ["Terms", "1,204", "check"],
  ];
  const columns = [LEFT, RIGHT, LEFT];
  const expected = ["  Headings      7  ok", "  Terms     1,204  check"];

  it("pads each column and right-aligns numbers", () => {
    const rows = texts.map((row) => row.map((text) => cell(text)));
    expect(columnLines(rows, columns)).toEqual(expected);
  });

  it("reads the same with the colour codes removed", () => {
    const rows = texts.map((row) => row.map((text) => cell(text, STYLE.bold)));
    const lines = columnLines(rows, columns);
    expect(lines).not.toEqual(expected);
    expect(lines.map((line) => stripVTControlCharacters(line))).toEqual(
      expected,
    );
  });

  it("keeps padding outside the painted text", () => {
    const rows = [
      [cell("a", STYLE.bold), cell("b")],
      [cell("long"), cell("c")],
    ];
    expect(columnLines(rows, [LEFT, LEFT])[0]).toBe(
      `  ${STYLE.bold("a")}     b`,
    );
    const numbers = [[cell("7", STYLE.bold)], [cell("120")]];
    expect(columnLines(numbers, [RIGHT])[0]).toBe(`    ${STYLE.bold("7")}`);
  });

  it("takes an indent", () => {
    expect(columnLines([[cell("a")]], [LEFT], { indent: 4 })).toEqual([
      "    a",
    ]);
  });

  it("counts width in code points", () => {
    const smile = String.fromCodePoint(0x1f600);
    const rows = [
      [cell(smile), cell("x")],
      [cell("ab"), cell("y")],
    ];
    expect(columnLines(rows, [LEFT, LEFT])).toEqual([
      `  ${smile}   x`,
      "  ab  y",
    ]);
  });

  it("prints nothing for the missing cells of a short row", () => {
    const rows = [
      [cell("a")],
      [cell("long"), cell("2"), cell("z")],
      [cell("b"), cell("")],
      [],
    ];
    expect(columnLines(rows, columns)).toEqual([
      "  a",
      "  long  2  z",
      "  b",
      "",
    ]);
  });

  it("prints cells past the last column as they are", () => {
    const rows = [[cell("a"), cell("b"), cell("c")], [cell("long")]];
    expect(columnLines(rows, [LEFT])).toEqual(["  a     b  c", "  long"]);
  });

  it("gives no lines for no rows", () => {
    expect(columnLines([], columns)).toEqual([]);
  });
});
