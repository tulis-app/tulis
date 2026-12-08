import type { Observation } from "../extract/observation.js";
import type { SourceRange } from "../markdown/ignored-ranges.js";
import { SourceLines } from "../markdown/source-lines.js";
import type {
  CheckFlag,
  CheckOutcome,
  TemplateRewrite,
  UndecidedCheck,
} from "./check-model.js";
import type { ChangedLines } from "./scope-model.js";

const BOM = String.fromCodePoint(0xfeff);

/** True when `sorted` (ascending) holds a number from `first` to `last`. */
function hasLineBetween(
  sorted: readonly number[],
  first: number,
  last: number,
): boolean {
  let low = 0;
  let high = sorted.length;
  while (low < high) {
    const middle = (low + high) >> 1;
    if ((sorted[middle] ?? 0) < first) low = middle + 1;
    else high = middle;
  }
  const found = sorted[low];
  return found !== undefined && found <= last;
}

/** The lines of the parsed text and the changed line numbers, sorted. */
function changedRangeTest(
  text: string,
  changed: Extract<ChangedLines, { kind: "changed" }>,
): (range: SourceRange, firstLine: number) => boolean {
  // Offsets point into the text with one leading BOM dropped, as the parser sees it.
  const lines = new SourceLines(text.startsWith(BOM) ? text.slice(1) : text);
  const sorted = [...changed.lines].sort((a, b) => a - b);
  return ({ start, end }, firstLine) => {
    const last = end > start ? lines.at(end - 1).line : firstLine;
    return hasLineBetween(sorted, firstLine, last);
  };
}

/**
 * The outcome limited to what the writer changed (spec 10.7). `text` is the
 * page text given to checkPage. Only `changed` limits anything: a flag stays
 * when its dimension does not start with `shape.` and its range touches a
 * changed line. Offsets that do not fit the text throw RangeError (a bug).
 */
export function limitToChangedLines(
  outcome: CheckOutcome,
  text: string,
  changed: ChangedLines,
): CheckOutcome {
  if (changed.kind !== "changed") return outcome;
  const touches = changedRangeTest(text, changed);

  function keep(observation: Observation): boolean {
    if (observation.dimension.startsWith("shape.")) return false;
    return touches(observation.range, observation.line);
  }
  const flags: CheckFlag[] = outcome.flags.filter((flag) =>
    keep(flag.observation),
  );
  function limit(entries: readonly UndecidedCheck[]): UndecidedCheck[] {
    const result: UndecidedCheck[] = [];
    for (const entry of entries) {
      const observations = entry.observations.filter(keep);
      if (observations.length > 0) result.push({ ...entry, observations });
    }
    return result;
  }
  return {
    flags,
    noClearConvention: limit(outcome.noClearConvention),
    tooFewDocs: limit(outcome.tooFewDocs),
  };
}

/**
 * The rewrites limited to what the writer changed, by the same rule as the
 * flags: a rewrite stays when any line of its sentence is changed. Nothing
 * is left for an empty set of changed lines.
 */
export function limitRewritesToChangedLines(
  rewrites: readonly TemplateRewrite[],
  text: string,
  changed: ChangedLines,
): readonly TemplateRewrite[] {
  if (changed.kind !== "changed") return rewrites;
  const touches = changedRangeTest(text, changed);
  return rewrites.filter((rewrite) => touches(rewrite.range, rewrite.line));
}
