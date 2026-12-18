import { toSafeText, type PendingGroup, type VariantGroup } from "@tulis/pena";
import { formatCount, formatPlural, shortCommit } from "./format.js";

const PATH_OPTIONS = { maxLength: 300 };

/** A word, ID or template text from the cache or the command line, safe for a terminal. */
function safe(text: string): string {
  return toSafeText(text);
}

function safePath(path: string): string {
  return toSafeText(path, PATH_OPTIONS);
}

function quoted(words: readonly [string, string]): string {
  return `"${safe(words[0])}" and "${safe(words[1])}"`;
}

/** The lines about sentence patterns, or none. */
function templateLines(group: PendingGroup): string[] {
  const templates = group.templates;
  if (templates === undefined) return [];
  const pairs =
    templates.templatePairs === 1
      ? "1 pair of sentence patterns differs"
      : `${formatPlural(templates.templatePairs, "pair")} of sentence patterns differ`;
  const example = templates.examples[0];
  const end = example === undefined ? "." : ". For example:";
  const lines = [
    `   ${pairs} only by these words, across ${formatPlural(templates.docs, "page")}${end}`,
  ];
  if (example !== undefined) {
    lines.push(`     ${safe(example.first)}`, `     ${safe(example.second)}`);
  }
  return lines;
}

/** The lines about swaps in the history, or none. */
function historyLines(group: PendingGroup): string[] {
  const history = group.history;
  if (history === undefined) return [];
  const example = history.examples[0];
  const end = example === undefined ? "." : ". For example:";
  const lines = [
    `   Editors swapped one for the other in ${formatPlural(history.commits, "commit")}${end}`,
  ];
  if (example !== undefined) {
    lines.push(
      `     ${safe(shortCommit(example.commit))}  ${safePath(example.path)}, line ${String(example.line)}`,
    );
  }
  return lines;
}

/** The lines that show what Tulis saw for a pair. */
function evidenceLines(group: PendingGroup): string[] {
  return [...templateLines(group), ...historyLines(group)];
}

function groupLines(group: PendingGroup, number: number): string[] {
  return [
    `${String(number)}. ${quoted(group.words)}   (ID: ${safe(group.id)})`,
    ...evidenceLines(group),
  ];
}

/** What `tulis variants review` shows for one pair before it asks. */
export function variantsReviewPairLines(
  group: PendingGroup,
  number: number,
  total: number,
): string[] {
  return [
    `${formatCount(number)} of ${formatCount(total)}: ${quoted(group.words)}   (ID: ${safe(group.id)})`,
    ...evidenceLines(group),
  ];
}

/** The question `tulis variants review` asks, with a trailing space. */
export function variantsReviewQuestion(): string {
  return "Check these as one word group? (y = yes, n = no, Enter = not now, q = stop) ";
}

/** Said when the answer was not one of the fixed answers. */
export function variantsReviewRepeatMessage(): string {
  return "Please type y, n or q, or press Enter to leave it for later.";
}

/** Said when the writer leaves a pair for later. */
export function variantsReviewLaterMessage(): string {
  return "Left for later.";
}

/** Said when a pair was turned down in a review. */
export function variantsReviewRejectedMessage(group: PendingGroup): string {
  return `Tulis won't suggest ${quoted(group.words)} again.`;
}

/** Said when `tulis variants review` is run with no terminal. */
export function variantsReviewNeedsTerminalMessage(): string {
  return "tulis variants review asks you questions, so it needs a terminal. In a script, use tulis variants accept <ID> or tulis variants reject <ID>.";
}

/** The lines at the end of a review. */
export function variantsReviewSummaryLines(counts: {
  readonly stopped: boolean;
  readonly added: number;
  readonly rejected: number;
  readonly left: number;
}): string[] {
  const { added, rejected, left } = counts;
  const lines = [
    `${counts.stopped ? "Stopped" : "Done"}: ${formatCount(added)} added, ${formatCount(rejected)} rejected, ${formatCount(left)} left for later.`,
  ];
  if (added > 0) {
    lines.push(
      "Your next run reads every doc again, because your word groups changed.",
    );
  }
  if (added + rejected > 0) {
    lines.push(
      "Commit .tulis/variants.yaml so your team gets your answers too.",
    );
  }
  return lines;
}

/** The line about pairs left out of the list. */
export function overLimitMessage(shown: number, left: number): string {
  return `Tulis shows the strongest ${formatPlural(shown, "pair")}. ${formatPlural(left, "weaker pair")} ${left === 1 ? "isn't" : "aren't"} shown.`;
}

/** The list that `tulis variants` prints, as lines. */
export function variantsListLines(
  groups: readonly PendingGroup[],
  overLimit: number,
): string[] {
  const lines = [
    `Tulis found ${formatPlural(groups.length, "word pair")} your docs may use for the same thing.`,
    "Nothing changes until you accept one.",
    "",
  ];
  groups.forEach((group, index) => {
    if (index > 0) lines.push("");
    lines.push(...groupLines(group, index + 1));
  });
  lines.push("");
  if (overLimit > 0) {
    lines.push(overLimitMessage(groups.length, overLimit), "");
  }
  lines.push(
    "To check a pair as one word group:  tulis variants accept <ID>",
    "To stop suggesting a pair:          tulis variants reject <ID>",
    "To answer them one at a time:       tulis variants review",
  );
  return lines;
}

/** No saved list yet. */
export function variantsNotLookedMessage(): string {
  return "Tulis hasn't looked for word pairs yet. Run tulis index first; it looks for them at the end.";
}

/** A saved list with nothing left to suggest. */
export function variantsNoneMessage(): string {
  return "Tulis has no word pairs to suggest right now. It looks again each time you run tulis index.";
}

/** The ID typed on the command line is not in the current list. */
export function variantsUnknownIdMessage(id: string): string {
  return `There's no suggested word pair with the ID "${safe(id)}". Run tulis variants to see the list.`;
}

function wordsOf(group: VariantGroup): readonly string[] {
  return group.kind === "synonym" ? group.variants : [group.noun, group.verb];
}

/** The line that says a group was added, then one line for each shipped group it switches off. */
export function variantsAddedLines(
  group: PendingGroup,
  switchedOff: readonly VariantGroup[],
): string[] {
  return [
    `Added the word group "${safe(group.id)}" (${safe(group.words[0])}, ${safe(group.words[1])}) to .tulis/variants.yaml.`,
    ...switchedOff.map(
      (seed) =>
        `This switches off the shipped word group "${safe(seed.id)}" (${wordsOf(seed).map(safe).join(", ")}) for this repo, so Tulis no longer checks those words unless you add them to one of your groups.`,
    ),
  ];
}

/** The lines printed after a group was added. */
export function variantsAcceptedLines(
  group: PendingGroup,
  switchedOff: readonly VariantGroup[],
): string[] {
  return [
    ...variantsAddedLines(group, switchedOff),
    "Your next run reads every doc again, because your word groups changed.",
    "Commit .tulis/variants.yaml so your team gets the group too.",
  ];
}

/** The ID is already used by an entry in the file. */
export function variantsIdTakenMessage(id: string): string {
  return `.tulis/variants.yaml already has an entry with the ID "${safe(id)}", so Tulis didn't add the group. Rename or remove that entry, then try again.`;
}

/** The file can't be changed. */
export function variantsRefusedMessage(reason: string): string {
  return `Tulis couldn't change .tulis/variants.yaml: ${safe(reason)}`;
}

/** The lines printed after a pair was turned down. */
export function variantsRejectedLines(group: PendingGroup): string[] {
  return [
    `Tulis won't suggest ${quoted(group.words)} again. This is saved in .tulis/variants.yaml, so your teammates won't be asked either.`,
    "Commit .tulis/variants.yaml so your team gets it too.",
  ];
}

/** The pair was already on the rejected list. */
export function variantsAlreadyRejectedMessage(
  words: readonly [string, string],
): string {
  return `${quoted(words)} are already on the rejected list in .tulis/variants.yaml.`;
}
