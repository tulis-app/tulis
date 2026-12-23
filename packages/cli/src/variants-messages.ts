import { toSafeText, type PendingGroup, type VariantGroup } from "@tulis/pena";
import { formatCount, formatPlural, shortCommit } from "./format.js";
import {
  columnLines,
  labelledLines,
  type Cell,
  type Column,
} from "./layout.js";
import { tableRule } from "./stats-messages.js";
import { PLAIN_STYLE, type Style } from "./style.js";

const PATH_OPTIONS = { maxLength: 300 };
const LEFT: Column = { align: "left" };
const RIGHT: Column = { align: "right" };

/** A word, ID or template text from the cache or the command line, safe for a terminal. */
function safe(text: string): string {
  return toSafeText(text);
}

function safePath(path: string): string {
  return toSafeText(path, PATH_OPTIONS);
}

/** "deployment, pod" */
function pairText(words: readonly [string, string]): string {
  return `${safe(words[0])}, ${safe(words[1])}`;
}

/** The counts for one kind of evidence, then an example when there is one. */
function evidenceLine(
  counts: string,
  example: string | undefined,
  style: Style,
): string {
  return example === undefined
    ? `  ${counts}`
    : `  ${counts}: ${style.dim(example)}`;
}

/** The lines that show what Tulis saw for a pair. */
function evidenceLines(group: PendingGroup, style: Style): string[] {
  const { templates, history } = group;
  const lines: string[] = [];
  if (templates !== undefined) {
    const example = templates.examples[0];
    lines.push(
      evidenceLine(
        `${formatPlural(templates.templatePairs, "sentence")}, ${formatPlural(templates.docs, "page")}`,
        example === undefined
          ? undefined
          : `"${safe(example.first)}", "${safe(example.second)}"`,
        style,
      ),
    );
  }
  if (history !== undefined) {
    const example = history.examples[0];
    lines.push(
      evidenceLine(
        formatPlural(history.commits, "edit"),
        example === undefined
          ? undefined
          : `${safePath(example.path)}:${String(example.line)} (${safe(shortCommit(example.commit))})`,
        style,
      ),
    );
  }
  return lines;
}

/** What `tulis variants review` shows for one pair before it asks. */
export function variantsReviewPairLines(
  group: PendingGroup,
  number: number,
  total: number,
  style: Style = PLAIN_STYLE,
): string[] {
  return [
    `${formatCount(number)} of ${formatCount(total)}  ${style.bold(pairText(group.words))}`,
    ...evidenceLines(group, style),
  ];
}

/** The question `tulis variants review` asks, with a trailing space. It has no colour, so the prompt knows its width. */
export function variantsReviewQuestion(): string {
  return "One word group? (y, n, Enter = later, q = stop) ";
}

/** Said when the answer was not one of the fixed answers. */
export function variantsReviewRepeatMessage(): string {
  return "Type y, n, q or Enter.";
}

/** Said when the writer leaves a pair for later. */
export function variantsReviewLaterMessage(): string {
  return "  Later";
}

/** Said when a pair was turned down in a review. */
export function variantsReviewRejectedMessage(): string {
  return "  Rejected";
}

/** Said when `tulis variants review` is run with no terminal. */
export function variantsReviewNeedsTerminalMessage(): string {
  return "tulis variants review needs a terminal. In a script, use accept or reject with an ID.";
}

const SHARE = "Commit .tulis/variants.yaml to share.";
const SHARE_AFTER_ADDING = `${SHARE} The next run reads every doc again.`;

/** The lines at the end of a review. */
export function variantsReviewSummaryLines(counts: {
  readonly added: number;
  readonly rejected: number;
  readonly left: number;
}): string[] {
  const { added, rejected, left } = counts;
  const lines = [
    `${formatCount(added)} added, ${formatCount(rejected)} rejected, ${formatCount(left)} left.`,
  ];
  if (added > 0) {
    lines.push(SHARE_AFTER_ADDING);
  } else if (rejected > 0) {
    lines.push(SHARE);
  }
  return lines;
}

/** The line about pairs left out of the list. */
export function overLimitMessage(left: number): string {
  return `+ ${formatPlural(left, "weaker pair")} not shown`;
}

/** A count in the table, or a dim "-" for none. */
function countCell(count: number | undefined, style: Style): Cell {
  return count === undefined || count === 0
    ? { text: "-", paint: style.dim }
    : { text: formatCount(count) };
}

/** The pairs as a table with a rule under its headings. */
function tableLines(groups: readonly PendingGroup[], style: Style): string[] {
  const header = ["Words", "Sentences", "Pages", "Edits", "ID"].map((text) => ({
    text,
    paint: style.dim,
  }));
  const rows = groups.map((group) => [
    { text: pairText(group.words) },
    countCell(group.templates?.templatePairs, style),
    countCell(group.templates?.docs, style),
    countCell(group.history?.commits, style),
    { text: safe(group.id) },
  ]);
  const all = [header, ...rows];
  const lines = columnLines(all, [LEFT, RIGHT, RIGHT, RIGHT, LEFT]);
  return [...lines.slice(0, 1), tableRule(all, style), ...lines.slice(1)];
}

/** The list that `tulis variants` prints, as lines. */
export function variantsListLines(
  groups: readonly PendingGroup[],
  overLimit: number,
  style: Style = PLAIN_STYLE,
): string[] {
  const row = (label: string, command: string) => ({
    label: { text: label, paint: style.dim },
    values: [{ text: command, paint: style.accent }],
  });
  return [
    style.bold(formatPlural(groups.length, "suggested word pair")),
    "",
    ...tableLines(groups, style),
    ...(overLimit > 0 ? [`  ${style.dim(overLimitMessage(overLimit))}`] : []),
    "",
    ...labelledLines([
      row("One by one", "tulis variants review"),
      row("Accept", "tulis variants accept <ID>"),
      row("Reject", "tulis variants reject <ID>"),
    ]),
  ];
}

/** No saved list yet. */
export function variantsNotLookedMessage(): string {
  return "No word pairs yet. Run tulis index first.";
}

/** A saved list with nothing left to suggest. */
export function variantsNoneMessage(): string {
  return "No word pairs to suggest.";
}

/** The ID typed on the command line is not in the current list. */
export function variantsUnknownIdMessage(id: string): string {
  return `No pair with the ID "${safe(id)}". See the list: tulis variants`;
}

function wordsOf(group: VariantGroup): readonly string[] {
  return group.kind === "synonym" ? group.variants : [group.noun, group.verb];
}

/** One line for each built-in group that adding a group switches off. */
export function variantsSwitchedOffLines(
  switchedOff: readonly VariantGroup[],
): string[] {
  return switchedOff.map(
    (seed) =>
      `This switches off the built-in group "${safe(seed.id)}" (${wordsOf(seed).map(safe).join(", ")}). Its words are no longer checked unless you add them to one of your groups.`,
  );
}

/** What a review says after a group was added. */
export function variantsAddedLines(
  switchedOff: readonly VariantGroup[],
): string[] {
  return ["Added", ...variantsSwitchedOffLines(switchedOff)].map(
    (line) => `  ${line}`,
  );
}

/** The lines printed after `tulis variants accept`. */
export function variantsAcceptedLines(
  group: PendingGroup,
  switchedOff: readonly VariantGroup[],
  style: Style = PLAIN_STYLE,
): string[] {
  return [
    `Added ${style.bold(pairText(group.words))} as one word group ${style.dim(`(${safe(group.id)})`)}`,
    ...variantsSwitchedOffLines(switchedOff),
    SHARE_AFTER_ADDING,
  ];
}

/** The ID is already used by an entry in the file. */
export function variantsIdTakenMessage(id: string): string {
  return `Not added: .tulis/variants.yaml already has the ID "${safe(id)}". Rename or remove that entry first.`;
}

/** The file can't be changed. */
export function variantsRefusedMessage(reason: string): string {
  const text = safe(reason);
  const trimmed = text.endsWith(".") ? text.slice(0, -1) : text;
  return `Not saved: can't change .tulis/variants.yaml (${trimmed}).`;
}

/** The lines printed after `tulis variants reject`. */
export function variantsRejectedLines(
  group: PendingGroup,
  style: Style = PLAIN_STYLE,
): string[] {
  return [
    `Rejected ${style.bold(pairText(group.words))}. Your team won't be asked again.`,
    SHARE,
  ];
}

/** The pair was already on the rejected list. */
export function variantsAlreadyRejectedMessage(
  words: readonly [string, string],
): string {
  return `${pairText(words)} is already rejected.`;
}
