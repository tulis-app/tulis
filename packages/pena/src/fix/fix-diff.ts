import { diffArrays } from "diff";
import { MAX_EDIT_LENGTH } from "../checker/changed-lines.js";
import type { FixHunk } from "./fix-model.js";

const BOM = "\uFEFF";

/** Lines without line endings or a leading BOM; a final line ending adds no empty line. */
function toLines(text: string): string[] {
  const body = text.startsWith(BOM) ? text.slice(BOM.length) : text;
  const lines = body.split(/\r?\n/);
  if (lines[lines.length - 1] === "") lines.pop();
  return lines;
}

/** One hunk for each run of lines the library found added or removed. */
function partHunks(parts: ReturnType<typeof diffArrays<string>>): FixHunk[] {
  const hunks: FixHunk[] = [];
  let beforeLine = 1;
  let afterLine = 1;
  let open:
    | {
        beforeStart: number;
        afterStart: number;
        before: string[];
        after: string[];
      }
    | undefined;
  const close = (): void => {
    if (open !== undefined) hunks.push(open);
    open = undefined;
  };
  for (const part of parts) {
    if (!part.added && !part.removed) {
      close();
      beforeLine += part.value.length;
      afterLine += part.value.length;
      continue;
    }
    open ??= {
      beforeStart: beforeLine,
      afterStart: afterLine,
      before: [],
      after: [],
    };
    if (part.removed) {
      open.before.push(...part.value);
      beforeLine += part.value.length;
    } else {
      open.after.push(...part.value);
      afterLine += part.value.length;
    }
  }
  close();
  return hunks;
}

/** Line against line, for texts with the same number of lines. */
function pairedHunks(
  before: readonly string[],
  after: readonly string[],
): FixHunk[] {
  const hunks: FixHunk[] = [];
  let start = 0;
  for (let i = 0; i <= before.length; i += 1) {
    if (i < before.length && before[i] !== after[i]) continue;
    if (i > start) {
      hunks.push({
        beforeStart: start + 1,
        before: before.slice(start, i),
        afterStart: start + 1,
        after: after.slice(start, i),
      });
    }
    start = i + 1;
  }
  return hunks;
}

/** One hunk from the first line that differs to the last. */
function spanHunk(
  before: readonly string[],
  after: readonly string[],
): FixHunk {
  const shortest = Math.min(before.length, after.length);
  let first = 0;
  while (first < shortest && before[first] === after[first]) first += 1;
  let last = 0;
  while (
    last < shortest - first &&
    before[before.length - 1 - last] === after[after.length - 1 - last]
  ) {
    last += 1;
  }
  return {
    beforeStart: first + 1,
    before: before.slice(first, before.length - last),
    afterStart: first + 1,
    after: after.slice(first, after.length - last),
  };
}

/** The changed lines between the page as read and the fixed page, with no context lines. */
export function fixDiffHunks(before: string, after: string): FixHunk[] {
  const read = toLines(before);
  const fixed = toLines(after);
  // The comparison's time grows with the square of the number of changed
  // lines, so it gives up past a limit and a linear one takes over.
  const parts = diffArrays(read, fixed, { maxEditLength: MAX_EDIT_LENGTH });
  if (parts !== undefined) return partHunks(parts);
  return read.length === fixed.length
    ? pairedHunks(read, fixed)
    : [spanHunk(read, fixed)];
}
