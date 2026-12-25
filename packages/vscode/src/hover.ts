// What a writer reads when pointing at a flag.
import { Hover, MarkdownString, Range, type HoverProvider } from "vscode";
import type { Highlights } from "./highlights.js";
import {
  HOVER_LABELS,
  LEVEL_NAMES,
  NO_AUTOMATIC_FIX,
} from "./validate-text.js";
import type { PageFlag, PagePlace } from "./worker/messages.js";

export function comparePlaces(first: PagePlace, second: PagePlace): number {
  return first.line - second.line || first.character - second.character;
}

/** The flags that share at least one place with these, ends included. */
export function flagsTouching(
  flags: readonly PageFlag[],
  start: PagePlace,
  end: PagePlace,
): readonly PageFlag[] {
  return flags.filter(
    (flag) =>
      comparePlaces(flag.start, end) <= 0 &&
      comparePlaces(start, flag.end) <= 0,
  );
}

const LINE_BREAKS = /\r\n|[\r\n\u2028\u2029]/g;
// Every ASCII character except letters, digits and the space, and a space at
// either end: Markdown doesn't make a name bold when a space is next to the **.
const MARKS = /^\s|\s$|[^A-Za-z0-9 \u0080-\u{10ffff}]/gu;

/**
 * Makes text from a page or repo show as written and do nothing else. Each
 * mark becomes its numbered entity, so no link, image, tag, icon or bare
 * address is left for Markdown to find.
 */
export function asPlainText(text: string): string {
  return text
    .replace(LINE_BREAKS, " ")
    .replace(MARKS, (mark) => `&#${String(mark.charCodeAt(0))};`);
}

function describe({ level, details, fix }: PageFlag): MarkdownString {
  const { name, youWrote, target, usedIn } = details;
  const lines = [
    `**${asPlainText(name)}** · ${LEVEL_NAMES[level]}`,
    `${HOVER_LABELS.youWrote}: ${asPlainText(youWrote)}`,
    `${HOVER_LABELS[target.kind]}: ${asPlainText(target.text)}`,
  ];
  if (usedIn !== undefined) {
    lines.push(`${HOVER_LABELS.usedIn}: ${asPlainText(usedIn)}`);
  }
  if (fix.kind === "none") lines.push(NO_AUTOMATIC_FIX);
  // Two spaces before a line break keep the lines apart in Markdown.
  return new MarkdownString(lines.join("  \n"));
}

/** The stretch all of these flags share: the latest start to the earliest end. */
function sharedRange(first: PageFlag, others: readonly PageFlag[]): Range {
  let { start, end } = first;
  for (const flag of others) {
    if (comparePlaces(flag.start, start) > 0) start = flag.start;
    if (comparePlaces(flag.end, end) < 0) end = flag.end;
  }
  return new Range(start.line, start.character, end.line, end.character);
}

export function createFlagHover(
  highlights: Pick<Highlights, "flags">,
): HoverProvider {
  return {
    provideHover(document, position) {
      const flags = highlights.flags(document) ?? [];
      const here = flagsTouching(flags, position, position);
      const [first, ...others] = here;
      if (first === undefined) return undefined;
      // With a range, the hover stays open while the pointer moves inside it.
      return new Hover(here.map(describe), sharedRange(first, others));
    },
  };
}
