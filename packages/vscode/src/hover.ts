// What a writer reads when pointing at a flag.
import { Hover, MarkdownString, Range, type HoverProvider } from "vscode";
import type { Highlights } from "./highlights.js";
import {
  HOVER_LABELS,
  LEVEL_NAMES,
  NO_AUTOMATIC_FIX,
  SHOW_EVIDENCE,
} from "./validate-text.js";
import type { PageFlag, PagePlace } from "./worker/messages.js";

/** Run by the link in the hover, with a page's address and a flag's index. */
export const SHOW_EVIDENCE_COMMAND = "tulis.showEvidence";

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

// What encodeURIComponent leaves as it is. A ")" would end a Markdown link.
const UNENCODED = /[()'!*~]/g;

function evidenceLink(address: string, index: number): string {
  // VS Code decodes a command's arguments twice. A "%" written as a JSON escape
  // is left alone by the second time, so an address keeps its "%20".
  const json = JSON.stringify([address, index]).replaceAll("%", "\\u0025");
  const argument = encodeURIComponent(json).replace(
    UNENCODED,
    (mark) => `%${mark.charCodeAt(0).toString(16).toUpperCase()}`,
  );
  return `[${SHOW_EVIDENCE}](command:${SHOW_EVIDENCE_COMMAND}?${argument})`;
}

function describe(
  { level, details, fix, evidence }: PageFlag,
  address: string,
  index: number,
): MarkdownString {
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
  if (evidence !== undefined) lines.push(evidenceLink(address, index));
  // Two spaces before a line break keep the lines apart in Markdown.
  const markdown = new MarkdownString(lines.join("  \n"));
  if (evidence !== undefined) {
    // This one command and no other may be run from the text.
    markdown.isTrusted = { enabledCommands: [SHOW_EVIDENCE_COMMAND] };
  }
  return markdown;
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
      const address = document.uri.toString();
      const parts = here.map((flag) =>
        describe(flag, address, flags.indexOf(flag)),
      );
      // With a range, the hover stays open while the pointer moves inside it.
      return new Hover(parts, sharedRange(first, others));
    },
  };
}
