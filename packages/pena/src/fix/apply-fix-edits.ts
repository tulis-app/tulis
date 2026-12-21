const BOM = "\uFEFF";

/**
 * Applies edits to the page text as read; keeps the BOM and every byte outside
 * the ranges. Edits may come in any order. Throws RangeError for an
 * out-of-range or overlapping edit.
 */
export function applyFixEdits(
  text: string,
  edits: readonly {
    readonly range: { readonly start: number; readonly end: number };
    readonly text: string;
  }[],
): string {
  const shift = text.startsWith(BOM) ? BOM.length : 0;
  const sorted = [...edits].sort((a, b) => a.range.start - b.range.start);
  let out = "";
  let next = 0;
  for (const edit of sorted) {
    const { start, end } = edit.range;
    const from = start + shift;
    const to = end + shift;
    if (
      !Number.isInteger(start) ||
      !Number.isInteger(end) ||
      start < 0 ||
      start > end ||
      to > text.length
    ) {
      throw new RangeError("A fix points outside the page.");
    }
    if (from < next) {
      throw new RangeError("Two fixes overlap.");
    }
    out += text.slice(next, from) + edit.text;
    next = to;
  }
  return out + text.slice(next);
}
