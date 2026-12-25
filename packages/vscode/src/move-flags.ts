// Keeps highlights on their words while the writer types. Nothing from
// VS Code is imported, so these are plain functions over lines and characters.
import type { PageFlag, PagePlace } from "./worker/messages.js";

export interface TextChange {
  readonly range: { readonly start: PagePlace; readonly end: PagePlace };
  readonly text: string;
}

/** A change, with where its new text ends once earlier changes are made. */
interface PlacedChange {
  readonly start: PagePlace;
  readonly end: PagePlace;
  readonly text: string;
  readonly newEnd: PagePlace;
}

const LINE_BREAK = /\r\n|\r|\n/;
const WHITE_SPACE = /\s/;

function compare(first: PagePlace, second: PagePlace): number {
  return first.line - second.line || first.character - second.character;
}

/** Where a place lands, given the last change that comes before it. */
function shift(place: PagePlace, change: PlacedChange | undefined): PagePlace {
  if (change === undefined) return place;
  const { end, newEnd } = change;
  if (place.line !== end.line) {
    const line = place.line + newEnd.line - end.line;
    return { line, character: place.character };
  }
  const character = newEnd.character + place.character - end.character;
  return { line: newEnd.line, character };
}

function endOfText(start: PagePlace, text: string): PagePlace {
  const lines = text.split(LINE_BREAK);
  const last = lines.at(-1) ?? "";
  return lines.length === 1
    ? { line: start.line, character: start.character + last.length }
    : { line: start.line + lines.length - 1, character: last.length };
}

/** The changes in page order. They never overlap. */
function placeChanges(changes: readonly TextChange[]): PlacedChange[] {
  // Of several insertions in one place, VS Code lists the last one first.
  const sorted = [...changes]
    .reverse()
    .sort(
      (first, second) =>
        compare(first.range.start, second.range.start) ||
        compare(first.range.end, second.range.end),
    );
  const placed: PlacedChange[] = [];
  for (const { range, text } of sorted) {
    const { start, end } = range;
    const newEnd = endOfText(shift(start, placed.at(-1)), text);
    placed.push({ start, end, text, newEnd });
  }
  return placed;
}

/**
 * The changes that can move or touch a flag. New line endings arrive as one
 * change that replaces the whole page with the same lines, which does neither.
 */
export function textChanges(
  changes: readonly TextChange[],
  endingsChanged: boolean,
): readonly TextChange[] {
  const [change] = changes;
  if (!endingsChanged || change === undefined || changes.length > 1) {
    return changes;
  }
  const { start, end } = change.range;
  const atTop = start.line === 0 && start.character === 0;
  const sameEnd = compare(endOfText(start, change.text), end) === 0;
  return atTop && sameEnd ? [] : changes;
}

/** True when new text put here joins on to what comes right after it. */
function joinsNext(text: string): boolean {
  return text !== "" && !WHITE_SPACE.test(text.charAt(text.length - 1));
}

/** True when new text put here joins on to what comes right before it. */
function joinsPrevious(text: string): boolean {
  return text !== "" && !WHITE_SPACE.test(text.charAt(0));
}

function touches(change: PlacedChange, flag: PageFlag): boolean {
  const fromEnd = compare(change.start, flag.end);
  const fromStart = compare(change.end, flag.start);
  return (
    (fromEnd < 0 && fromStart > 0) ||
    (fromEnd === 0 && joinsPrevious(change.text)) ||
    (fromStart === 0 && joinsNext(change.text))
  );
}

/** How many changes pass `isBefore`, which only a leading run of them does. */
function countBefore(
  changes: readonly PlacedChange[],
  isBefore: (change: PlacedChange) => boolean,
): number {
  let low = 0;
  let high = changes.length;
  while (low < high) {
    const middle = Math.floor((low + high) / 2);
    const change = changes[middle];
    if (change !== undefined && isBefore(change)) low = middle + 1;
    else high = middle;
  }
  return low;
}

function isTouched(flag: PageFlag, changes: readonly PlacedChange[]): boolean {
  // Only changes that reach the flag can touch it, and they sit together.
  let index = countBefore(
    changes,
    (change) => compare(change.end, flag.start) < 0,
  );
  for (; index < changes.length; index += 1) {
    const change = changes[index];
    if (change === undefined || compare(change.start, flag.end) > 0) break;
    if (touches(change, flag)) return true;
  }
  return false;
}

/** The flags after an edit: moved with their text, without the ones the edit touched. */
export function moveFlags(
  flags: readonly PageFlag[],
  changes: readonly TextChange[],
): readonly PageFlag[] {
  const placed = placeChanges(changes);
  const kept: PageFlag[] = [];
  let changed = false;
  for (const flag of flags) {
    if (isTouched(flag, placed)) {
      changed = true;
      continue;
    }
    // Text typed at the start pushes the flag along. Text typed at the end
    // stays outside it.
    const pushingStart = countBefore(
      placed,
      (change) => compare(change.end, flag.start) <= 0,
    );
    const pushingEnd = countBefore(
      placed,
      (change) => compare(change.start, flag.end) < 0,
    );
    const start = shift(flag.start, placed[pushingStart - 1]);
    const end = shift(flag.end, placed[pushingEnd - 1]);
    if (compare(start, flag.start) === 0 && compare(end, flag.end) === 0) {
      kept.push(flag);
    } else {
      changed = true;
      kept.push({ level: flag.level, start, end });
    }
  }
  return changed ? kept : flags;
}
