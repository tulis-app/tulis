import type { CheckFlag } from "../checker/check-model.js";
import { codeBlockFixEdits } from "./code-block-fixes.js";
import type { FixEdit } from "./fix-model.js";
import { markFixEdits } from "./mark-fixes.js";

/**
 * The edits that fix one flag of a check that changes only a few characters,
 * or undefined when Tulis can't fix it safely and leaves it to the writer.
 *
 * `source` is the parsed source: the page text without a leading BOM, the
 * text that observation ranges point into. The edits carry the flag's check
 * ID, are sorted by position, never overlap, and may be insertions (start
 * equal to end).
 */
export function flagFixEdits(
  flag: CheckFlag,
  source: string,
): readonly FixEdit[] | undefined {
  return codeBlockFixEdits(flag, source) ?? markFixEdits(flag, source);
}
