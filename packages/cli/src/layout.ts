/** A piece of text and how to paint it. Padding is worked out from `text`, so colour never shifts a column. */
// Nothing here cleans text: `text` must already be safe for a terminal.
export interface Cell {
  readonly text: string;
  readonly paint?: (text: string) => string;
}

export interface Column {
  readonly align: "left" | "right";
}

const DEFAULT_INDENT = 2;
const GAP = "  ";

/** Width in code points. */
function widthOf(text: string): number {
  return Array.from(text).length;
}

/** One line. Empty cells at the end are dropped, so no line ends in spaces. */
function lineOf(
  cells: readonly Cell[],
  widths: readonly number[],
  columns: readonly Column[],
  indent: number,
): string {
  const last = cells.findLastIndex((cell) => cell.text.trimEnd() !== "");
  if (last === -1) {
    return "";
  }
  const parts = cells.slice(0, last + 1).map((cell, i) => {
    const text = i === last ? cell.text.trimEnd() : cell.text;
    const painted = cell.paint === undefined ? text : cell.paint(text);
    const padding = " ".repeat(Math.max(0, (widths[i] ?? 0) - widthOf(text)));
    if (columns[i]?.align === "right") {
      return padding + painted;
    }
    return i === last ? painted : painted + padding;
  });
  return " ".repeat(indent) + parts.join(GAP);
}

/** Label and value lines with every value in one column. A row may hold several values: the first goes beside the label, the others below it in the value column. A row with no values is left out. */
export function labelledLines(
  rows: readonly {
    readonly label: Cell;
    readonly values: readonly Cell[];
  }[],
  options: { readonly indent?: number; readonly labelWidth?: number } = {},
): string[] {
  const indent = options.indent ?? DEFAULT_INDENT;
  const shown = rows.filter((row) => row.values.length > 0);
  const labelWidth = shown.reduce(
    (widest, row) => Math.max(widest, widthOf(row.label.text)),
    options.labelWidth ?? 0,
  );
  const columns: readonly Column[] = [{ align: "left" }, { align: "left" }];
  return shown.flatMap((row) =>
    row.values.map((value, i) =>
      lineOf(
        [i === 0 ? row.label : { text: "" }, value],
        [labelWidth],
        columns,
        indent,
      ),
    ),
  );
}

/** Rows with every column padded to its widest cell, two spaces between columns. */
export function columnLines(
  rows: readonly (readonly Cell[])[],
  columns: readonly Column[],
  options: { readonly indent?: number } = {},
): string[] {
  const indent = options.indent ?? DEFAULT_INDENT;
  const widths = columns.map((_column, i) =>
    rows.reduce(
      (widest, row) => Math.max(widest, widthOf(row[i]?.text ?? "")),
      0,
    ),
  );
  return rows.map((row) => lineOf(row, widths, columns, indent));
}
