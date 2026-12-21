import { diffArrays } from "diff";
import type { FixHunk } from "./fix-model.js";

const BOM = "\uFEFF";

/** Lines without line endings or a leading BOM; a final line ending adds no empty line. */
function toLines(text: string): string[] {
  const body = text.startsWith(BOM) ? text.slice(BOM.length) : text;
  const lines = body.split(/\r?\n/);
  if (lines[lines.length - 1] === "") lines.pop();
  return lines;
}

/** The changed lines between the page as read and the fixed page, with no context lines. */
export function fixDiffHunks(before: string, after: string): FixHunk[] {
  const parts = diffArrays(toLines(before), toLines(after));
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
