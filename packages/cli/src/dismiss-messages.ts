import { DISMISSALS_TO_HIDE, toSafeText } from "@tulis/pena";
import { formatCount } from "./format.js";
import { labelledLines } from "./layout.js";
import { plainCheckName } from "./messages.js";
import { PLAIN_STYLE, type Style } from "./style.js";

const NAME_OPTIONS = { maxLength: 300 };

/** A check name typed on the command line, safe for a terminal. */
function safeName(name: string): string {
  return toSafeText(name, NAME_OPTIONS);
}

/** How the team's total changes what Tulis shows. */
function totalText(total: number): string {
  const effect =
    total >= DISMISSALS_TO_HIDE
      ? "These flags are now hidden."
      : `At ${formatCount(DISMISSALS_TO_HIDE)}, these flags are hidden.`;
  return `${formatCount(total)}. ${effect}`;
}

/** What is printed after a dismissal is saved. `total` is the team's total. */
export function dismissSavedMessages(
  check: string,
  total: number,
  fileName: string,
  style: Style = PLAIN_STYLE,
): string[] {
  const plain = toSafeText(plainCheckName(check), NAME_OPTIONS);
  const file = decisionsPath(fileName);
  const row = (label: string, value: string) => ({
    label: { text: label, paint: style.dim },
    values: [{ text: value }],
  });
  return [
    `Dismissed ${style.bold(plain)} ${style.dim(`(${safeName(check)})`)}`,
    "",
    ...labelledLines([
      row("Team total", totalText(total)),
      row("Saved in", `${file}. Commit it to share.`),
    ]),
  ];
}

export function dismissNoWriterNameMessage(): string {
  return `Not saved: your git user name isn't set. Run git config --global user.name "Your Name".`;
}

export function dismissUnknownNameMessage(name: string): string {
  return `No check named "${safeName(name)}". Copy the name from a flag in tulis check.`;
}

/** Why a check with a term the team chose can't be dismissed. */
export function dismissTeamChoiceMessage(name: string, term: string): string {
  return `Not dismissed: your team chose "${toSafeText(term, NAME_OPTIONS)}" ("preferred" in .tulis/variants.yaml). To skip one place, put <!-- tulis-ignore ${safeName(name)} --> above it, or {/* tulis-ignore ${safeName(name)} */} in an .mdx page.`;
}

function decisionsPath(fileName: string): string {
  return `.tulis/decisions/${toSafeText(fileName, NAME_OPTIONS)}`;
}

/** For a file whose problems were printed just before. */
export function dismissRefusedMessage(fileName: string): string {
  return `Not saved: fix the problems above in ${decisionsPath(fileName)} first.`;
}

/** For a refusal that nothing printed before explains; `reason` is one sentence. */
export function dismissNotSavedMessage(
  fileName: string,
  reason: string,
): string {
  return `Not saved in ${decisionsPath(fileName)}: ${toSafeText(reason, NAME_OPTIONS)}`;
}
