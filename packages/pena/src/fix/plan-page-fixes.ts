import { TEMPLATE_REWRITE_CHECK } from "../checker/check-model.js";
import type { CheckOutcome, TemplateRewrite } from "../checker/check-model.js";
import type { SourceRange } from "../markdown/ignored-ranges.js";
import type { FixEdit, PageFixPlan } from "./fix-model.js";

const BOM = "\uFEFF";

/** Does the range hold at least one character and sit inside the source? */
function isUsable(range: SourceRange, sourceLength: number): boolean {
  return (
    Number.isInteger(range.start) &&
    Number.isInteger(range.end) &&
    range.start >= 0 &&
    range.start < range.end &&
    range.end <= sourceLength
  );
}

/** Whitespace runs collapsed to one space, then trimmed. */
function collapse(text: string): string {
  return text.split(/\s+/).filter(Boolean).join(" ");
}

function hasLineBreak(text: string): boolean {
  return text.includes("\n") || text.includes("\r");
}

/**
 * Turns the flags and rewrites that carry replacement text into edits. Every
 * other flag stays for a person to decide.
 */
export function planPageFixes(
  check: {
    readonly outcome: CheckOutcome;
    readonly rewrites: readonly TemplateRewrite[];
  },
  text: string,
): PageFixPlan {
  const source = text.startsWith(BOM) ? text.slice(BOM.length) : text;
  const total = check.outcome.flags.length + check.rewrites.length;

  // Rewrites, in page order; one that overlaps an accepted one is left.
  const rewrites: { readonly range: SourceRange; readonly edit: FixEdit }[] =
    [];
  let lastRewriteEnd = -1;
  const orderedRewrites = [...check.rewrites].sort(
    (a, b) => a.range.start - b.range.start,
  );
  for (const rewrite of orderedRewrites) {
    if (!isUsable(rewrite.range, source.length)) continue;
    if (rewrite.range.start < lastRewriteEnd) continue;
    const written = source.slice(rewrite.range.start, rewrite.range.end);
    if (hasLineBreak(written) || collapse(written) !== rewrite.text) continue;
    rewrites.push({
      range: rewrite.range,
      edit: {
        range: rewrite.range,
        text: rewrite.rewrite,
        checkId: TEMPLATE_REWRITE_CHECK,
      },
    });
    lastRewriteEnd = rewrite.range.end;
  }

  // Word flags, in page order.
  const words = check.outcome.flags
    .filter((flag) => flag.suggestion !== undefined)
    .sort((a, b) => a.observation.range.start - b.observation.range.start);
  const wordEdits: FixEdit[] = [];
  let absorbed = 0;
  let lastEditEnd = -1;
  for (const flag of words) {
    const range = flag.observation.range;
    if (flag.suggestion === undefined || !isUsable(range, source.length)) {
      continue;
    }
    const inside = rewrites.some(
      (r) => range.start >= r.range.start && range.end <= r.range.end,
    );
    if (inside) {
      absorbed += 1;
      continue;
    }
    const overlapsRewrite = rewrites.some(
      (r) => range.start < r.range.end && r.range.start < range.end,
    );
    if (overlapsRewrite || range.start < lastEditEnd) continue;
    if (flag.suggestion === source.slice(range.start, range.end)) continue;
    wordEdits.push({
      range,
      text: flag.suggestion,
      checkId: flag.observation.dimension,
    });
    lastEditEnd = range.end;
  }

  const edits = [...rewrites.map((r) => r.edit), ...wordEdits].sort(
    (a, b) => a.range.start - b.range.start,
  );
  return { edits, left: total - edits.length - absorbed };
}
