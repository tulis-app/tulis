// Which of a page's fixes can go in together, and which of them went in.
// Nothing from VS Code or the engine is imported, so these are plain functions
// over places and texts.
import type { PageEdit, PageFlag, PagePlace } from "./worker/messages.js";

const LINE_BREAKS = /\r\n|\r|\n/g;

/** True when two texts differ at most in their line endings. */
export function sameButForLineEndings(first: string, second: string): boolean {
  return first.replace(LINE_BREAKS, "\n") === second.replace(LINE_BREAKS, "\n");
}

/**
 * The most ways of placing groups that are followed. A usual page needs one or
 * two for each group; only a page of one short text over and over needs more,
 * and it must not freeze the editor or fill its memory.
 */
const MAX_PLACINGS = 200_000;

/** Fixes that go in with one tick: usually one flag's. */
export interface FixGroup {
  readonly edit: PageEdit;
  /** The check of each fix in it that has one. */
  readonly checks: readonly string[];
}

interface Span {
  readonly start: PagePlace;
  readonly end: PagePlace;
}

type EditsFix = Extract<PageFlag["fix"], { readonly kind: "edits" }>;

interface Candidate {
  readonly flag: PageFlag;
  readonly fix: EditsFix;
}

function compare(first: PagePlace, second: PagePlace): number {
  return first.line - second.line || first.character - second.character;
}

function compareText(first: string, second: string): number {
  if (first < second) return -1;
  return first > second ? 1 : 0;
}

/**
 * The same rule as `tulis fix`: an insertion clashes with a range that starts
 * at it or holds it, and with another insertion in the same place.
 */
function overlaps(a: Span, b: Span): boolean {
  const aInsert = compare(a.start, a.end) === 0;
  const bInsert = compare(b.start, b.end) === 0;
  if (aInsert && bInsert) return compare(a.start, b.start) === 0;
  if (aInsert) {
    return compare(b.start, a.start) <= 0 && compare(a.start, b.end) < 0;
  }
  if (bInsert) {
    return compare(a.start, b.start) <= 0 && compare(b.start, a.end) < 0;
  }
  return compare(a.start, b.end) < 0 && compare(b.start, a.end) < 0;
}

/** The index of the first edit that starts at or after `start`. */
function firstFrom(edits: readonly PageEdit[], start: PagePlace): number {
  let low = 0;
  let high = edits.length;
  while (low < high) {
    const middle = (low + high) >> 1;
    const edit = edits[middle];
    if (edit !== undefined && compare(edit.start, start) < 0) low = middle + 1;
    else high = middle;
  }
  return low;
}

/** `accepted` is in page order and never overlaps, so two neighbours decide. */
function clashes(accepted: readonly PageEdit[], edit: PageEdit): boolean {
  const index = firstFrom(accepted, edit.start);
  const before = accepted[index - 1];
  const at = accepted[index];
  return (
    (before !== undefined && overlaps(edit, before)) ||
    (at !== undefined && overlaps(edit, at))
  );
}

/** The fixes `tulis fix` would pick from these flags, in the order picked. */
function pick(
  flags: readonly PageFlag[],
  textOf: (start: PagePlace, end: PagePlace) => string,
): Candidate[] {
  const candidates: Candidate[] = [];
  for (const flag of flags) {
    const { fix } = flag;
    if (
      fix.kind === "edits" &&
      fix.edits.every((edit) =>
        sameButForLineEndings(textOf(edit.start, edit.end), edit.before),
      )
    ) {
      candidates.push({ flag, fix });
    }
  }
  candidates.sort(
    (a, b) =>
      a.fix.order - b.fix.order ||
      compare(a.flag.start, b.flag.start) ||
      compare(a.flag.end, b.flag.end) ||
      compareText(a.fix.check ?? "", b.fix.check ?? ""),
  );
  const accepted: PageEdit[] = [];
  return candidates.filter(({ fix }) => {
    if (fix.edits.some((edit) => clashes(accepted, edit))) return false;
    for (const edit of fix.edits) {
      accepted.splice(firstFrom(accepted, edit.start), 0, edit);
    }
    return true;
  });
}

/** One fix, or several whose stretches of the page overlap. */
interface Cluster extends Span {
  readonly edits: PageEdit[];
  readonly checks: string[];
}

function clusterOf({ fix }: Candidate): Cluster | undefined {
  const first = fix.edits[0];
  const last = fix.edits.at(-1);
  if (first === undefined || last === undefined) return undefined;
  return {
    start: first.start,
    end: last.end,
    edits: [...fix.edits],
    checks: fix.check === undefined ? [] : [fix.check],
  };
}

/** Joins the stretches that overlap, so that no two groups share text. */
function join(clusters: readonly Cluster[]): Cluster[] {
  const sorted = [...clusters].sort(
    (a, b) => compare(a.start, b.start) || compare(a.end, b.end),
  );
  const joined: Cluster[] = [];
  for (const cluster of sorted) {
    const last = joined.at(-1);
    if (last === undefined || !overlaps(last, cluster)) {
      joined.push(cluster);
      continue;
    }
    // Added to in place: copying would be slow when many fixes join.
    for (const edit of cluster.edits) last.edits.push(edit);
    for (const check of cluster.checks) last.checks.push(check);
    if (compare(cluster.end, last.end) > 0) {
      joined[joined.length - 1] = { ...last, end: cluster.end };
    }
  }
  return joined;
}

/** The whole stretch as one replacement, the text between its edits kept. */
function toGroup(
  { start, end, edits, checks }: Cluster,
  textOf: (start: PagePlace, end: PagePlace) => string,
): FixGroup {
  edits.sort((a, b) => compare(a.start, b.start));
  let after = "";
  let from = start;
  for (const edit of edits) {
    after += textOf(from, edit.start) + edit.after;
    from = edit.end;
  }
  after += textOf(from, end);
  return { edit: { start, end, before: textOf(start, end), after }, checks };
}

/** The fixes that can go in together, in page order. */
export function groupPageFixes(
  flags: readonly PageFlag[],
  textOf: (start: PagePlace, end: PagePlace) => string,
): readonly FixGroup[] {
  const clusters = pick(flags, textOf).flatMap(
    (candidate) => clusterOf(candidate) ?? [],
  );
  return join(clusters).map((cluster) => toGroup(cluster, textOf));
}

/** Where each line starts in the text. */
function lineStarts(text: string): number[] {
  const starts = [0];
  for (const match of text.matchAll(LINE_BREAKS)) {
    starts.push(match.index + match[0].length);
  }
  return starts;
}

/** One group as offsets into the page it was made for. */
interface Placed {
  readonly group: FixGroup;
  readonly from: number;
  readonly to: number;
  /** What the editor puts there. */
  readonly text: string;
}

/** The groups put in so far, last one first. */
interface Chain {
  readonly group: FixGroup;
  readonly earlier: Chain | undefined;
}

function place(
  before: string,
  groups: readonly FixGroup[],
): Placed[] | undefined {
  const starts = lineStarts(before);
  const offset = ({ line, character }: PagePlace): number =>
    (starts[line] ?? before.length) + character;
  // The editor gives new text the page's own line endings.
  const lineEnding = before.includes("\r\n") ? "\r\n" : "\n";
  const placed: Placed[] = [];
  let last = 0;
  for (const group of groups) {
    const { start, end } = group.edit;
    const from = offset(start);
    const to = offset(end);
    const old = before.slice(from, to);
    if (from < last || !sameButForLineEndings(old, group.edit.before)) {
      return undefined;
    }
    const text = group.edit.after.replace(LINE_BREAKS, lineEnding);
    placed.push({ group, from, to, text });
    last = to;
  }
  return placed;
}

/**
 * How much longer or shorter the groups from each index on can make the page:
 * the least and the most.
 */
function reachFrom(placed: readonly Placed[]): [number[], number[]] {
  const least = new Array<number>(placed.length + 1).fill(0);
  const most = new Array<number>(placed.length + 1).fill(0);
  for (let index = placed.length - 1; index >= 0; index -= 1) {
    const { from, to, text } = placed[index] ?? { from: 0, to: 0, text: "" };
    const grows = text.length - (to - from);
    least[index] = (least[index + 1] ?? 0) + Math.min(0, grows);
    most[index] = (most[index + 1] ?? 0) + Math.max(0, grows);
  }
  return [least, most];
}

/**
 * Which groups are in the page now. Undefined when the change is not theirs,
 * or when the page repeats itself so much that finding out takes too long.
 * `before` is the page the groups were made for, and `after` is the page now.
 *
 * The editor may report a change cut down to less than the group, so this goes
 * by the two texts. The pages are compared group by group, keeping for each
 * group every distance the text after it may have moved by. That distance is
 * all that matters for the rest of the page, so no set of groups is tried
 * twice, also when the same words come again and again.
 */
export function appliedGroups({
  before,
  after,
  groups,
}: {
  readonly before: string;
  readonly after: string;
  readonly groups: readonly FixGroup[];
}): readonly FixGroup[] | undefined {
  if (before === after) return [];
  const placed = place(before, groups);
  if (placed === undefined) return undefined;
  const moved = after.length - before.length;
  const [least, most] = reachFrom(placed);
  const head = before.slice(0, placed[0]?.from);
  if (!after.startsWith(head)) return undefined;

  let placings = 0;
  let shifts = new Map<number, Chain | undefined>([[0, undefined]]);
  for (const [index, { group, from, to, text }] of placed.entries()) {
    const old = before.slice(from, to);
    // The unchanged text up to the next group.
    const gap = before.slice(to, placed[index + 1]?.from);
    const next = new Map<number, Chain | undefined>();
    const reach = (shift: number, chain: Chain | undefined): void => {
      const rest = moved - shift;
      if (
        !next.has(shift) &&
        rest >= (least[index + 1] ?? 0) &&
        rest <= (most[index + 1] ?? 0) &&
        after.startsWith(gap, to + shift)
      ) {
        next.set(shift, chain);
      }
    };
    for (const [shift, chain] of shifts) {
      if (after.startsWith(old, from + shift)) reach(shift, chain);
      if (after.startsWith(text, from + shift)) {
        reach(shift + text.length - old.length, { group, earlier: chain });
      }
    }
    placings += next.size;
    if (next.size === 0 || placings > MAX_PLACINGS) return undefined;
    shifts = next;
  }

  if (!shifts.has(moved)) return undefined;
  const found: FixGroup[] = [];
  for (let at = shifts.get(moved); at !== undefined; at = at.earlier) {
    found.push(at.group);
  }
  return found.reverse();
}
