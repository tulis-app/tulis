import { TEMPLATE_REWRITE_CHECK } from "../checker/check-model.js";
import type {
  CheckFlag,
  CheckOutcome,
  TemplateRewrite,
} from "../checker/check-model.js";
import type { SourceRange } from "../markdown/ignored-ranges.js";
import { flagFixEdits } from "./flag-fixes.js";
import type {
  FixEdit,
  FixItem,
  FixLeftReason,
  PageFixPlan,
} from "./fix-model.js";
import { isUsableRange } from "./source-range.js";

const BOM = "\uFEFF";

/** Whitespace runs collapsed to one space, then trimmed. */
function collapse(text: string): string {
  return text.split(/\s+/).filter(Boolean).join(" ");
}

function compareText(a: string, b: string): number {
  if (a < b) return -1;
  return a > b ? 1 : 0;
}

function hasLineBreak(text: string): boolean {
  return text.includes("\n") || text.includes("\r");
}

/**
 * Do two ranges clash? An insertion (start equal to end) at point p clashes
 * with a range when `start <= p < end`, so one right at the end of an edit is
 * fine and one at its start is not; two insertions clash at the same point.
 */
function overlaps(a: SourceRange, b: SourceRange): boolean {
  const aInsert = a.start === a.end;
  const bInsert = b.start === b.end;
  if (aInsert && bInsert) return a.start === b.start;
  if (aInsert) return b.start <= a.start && a.start < b.end;
  if (bInsert) return a.start <= b.start && b.start < a.end;
  return a.start < b.end && b.start < a.end;
}

/** Edits that never overlap, kept sorted by start. */
class AcceptedEdits {
  private readonly edits: FixEdit[] = [];

  /** The index of the first edit that starts at or after `start`. */
  private firstFrom(start: number): number {
    let low = 0;
    let high = this.edits.length;
    while (low < high) {
      const mid = (low + high) >> 1;
      const edit = this.edits[mid];
      if (edit !== undefined && edit.range.start < start) {
        low = mid + 1;
      } else {
        high = mid;
      }
    }
    return low;
  }

  clashes(range: SourceRange): boolean {
    const index = this.firstFrom(range.start);
    const before = this.edits[index - 1];
    const at = this.edits[index];
    return (
      (before !== undefined && overlaps(range, before.range)) ||
      (at !== undefined && overlaps(range, at.range))
    );
  }

  add(edits: readonly FixEdit[]): void {
    if (edits.length === 1 && edits[0] !== undefined) {
      this.edits.splice(this.firstFrom(edits[0].range.start), 0, edits[0]);
      return;
    }
    const merged = [...this.edits, ...edits].sort(
      (a, b) => a.range.start - b.range.start,
    );
    this.edits.length = 0;
    this.edits.push(...merged);
  }

  all(): readonly FixEdit[] {
    return this.edits;
  }
}

type Subject = FixItem["subject"];

function isFlag(subject: Subject): subject is CheckFlag {
  return "observation" in subject;
}

function rangeOf(subject: Subject): SourceRange {
  return isFlag(subject) ? subject.observation.range : subject.range;
}

/** By start; on a tie a flag comes before a rewrite, as `tulis check` lists them. */
function inPageOrder(items: readonly FixItem[]): FixItem[] {
  const rank = (item: FixItem): number => (isFlag(item.subject) ? 0 : 1);
  return [...items].sort(
    (a, b) =>
      rangeOf(a.subject).start - rangeOf(b.subject).start || rank(a) - rank(b),
  );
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
  const items: FixItem[] = [];
  const leave = (subject: Subject, reason: FixLeftReason): void => {
    items.push({ subject, status: "left", reason, edits: [] });
  };
  const fix = (subject: Subject, edits: readonly FixEdit[]): void => {
    items.push({ subject, status: "fixed", reason: undefined, edits });
  };

  // Rewrites, in page order; one that overlaps an accepted one is left.
  const rewrites: { readonly range: SourceRange; readonly edit: FixEdit }[] =
    [];
  let lastRewriteEnd = -1;
  const orderedRewrites = [...check.rewrites].sort(
    (a, b) => a.range.start - b.range.start,
  );
  for (const rewrite of orderedRewrites) {
    if (!isUsableRange(rewrite.range, source.length)) {
      leave(rewrite, "cannot-place");
      continue;
    }
    if (rewrite.range.start < lastRewriteEnd) {
      leave(rewrite, "overlaps-another-fix");
      continue;
    }
    const written = source.slice(rewrite.range.start, rewrite.range.end);
    if (hasLineBreak(written) || collapse(written) !== rewrite.text) {
      leave(rewrite, "cannot-place");
      continue;
    }
    const edit = {
      range: rewrite.range,
      text: rewrite.rewrite,
      checkId: TEMPLATE_REWRITE_CHECK,
    };
    rewrites.push({ range: rewrite.range, edit });
    fix(rewrite, [edit]);
    lastRewriteEnd = rewrite.range.end;
  }

  const accepted = new AcceptedEdits();
  accepted.add(rewrites.map((r) => r.edit));
  let fixed = 0;
  const fixedByCheck = new Map<string, number>();
  const countFixed = (checkId: string): void => {
    fixed += 1;
    fixedByCheck.set(checkId, (fixedByCheck.get(checkId) ?? 0) + 1);
  };
  for (const rewrite of rewrites) countFixed(rewrite.edit.checkId);

  // Word flags, in page order.
  const words = check.outcome.flags
    .filter((flag) => flag.suggestion !== undefined)
    .sort((a, b) => a.observation.range.start - b.observation.range.start);
  let absorbed = 0;
  for (const flag of words) {
    const range = flag.observation.range;
    if (flag.suggestion === undefined || !isUsableRange(range, source.length)) {
      leave(flag, "cannot-place");
      continue;
    }
    const inside = rewrites.some(
      (r) => range.start >= r.range.start && range.end <= r.range.end,
    );
    if (inside) {
      absorbed += 1;
      items.push({
        subject: flag,
        status: "inside-rewrite",
        reason: undefined,
        edits: [],
      });
      continue;
    }
    if (accepted.clashes(range)) {
      leave(flag, "overlaps-another-fix");
      continue;
    }
    if (flag.suggestion === source.slice(range.start, range.end)) {
      leave(flag, "already-written");
      continue;
    }
    const edit = {
      range,
      text: flag.suggestion,
      checkId: flag.observation.dimension,
    };
    accepted.add([edit]);
    fix(flag, [edit]);
    countFixed(flag.observation.dimension);
  }

  // Every other shown flag, in page order, with the fixes that change only
  // a few characters. A flag is fixed whole or not at all.
  const small = check.outcome.flags
    .filter((flag) => flag.suggestion === undefined)
    .sort(
      (a, b) =>
        a.observation.range.start - b.observation.range.start ||
        a.observation.range.end - b.observation.range.end ||
        compareText(a.observation.dimension, b.observation.dimension),
    );
  for (const flag of small) {
    if (!isUsableRange(flag.observation.range, source.length)) {
      leave(flag, "cannot-place");
      continue;
    }
    const edits = flagFixEdits(flag, source);
    if (edits === undefined || edits.length === 0) {
      leave(flag, "no-automatic-fix");
      continue;
    }
    if (edits.some((edit) => accepted.clashes(edit.range))) {
      leave(flag, "overlaps-another-fix");
      continue;
    }
    accepted.add(edits);
    fix(flag, edits);
    countFixed(flag.observation.dimension);
  }

  return {
    edits: accepted.all(),
    fixed,
    fixedByCheck,
    left: total - fixed - absorbed,
    items: inPageOrder(items),
  };
}
