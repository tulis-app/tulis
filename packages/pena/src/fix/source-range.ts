import type { SourceRange } from "../markdown/ignored-ranges.js";

/** Does the range hold at least one character and sit inside the source? */
export function isUsableRange(
  range: SourceRange,
  sourceLength: number,
): boolean {
  return (
    Number.isInteger(range.start) &&
    Number.isInteger(range.end) &&
    range.start >= 0 &&
    range.start < range.end &&
    range.end <= sourceLength
  );
}
