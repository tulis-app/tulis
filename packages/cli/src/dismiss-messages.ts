import { DISMISSALS_TO_HIDE, toSafeText } from "@tulis/pena";
import { formatCount, formatPlural } from "./format.js";
import { plainCheckName } from "./messages.js";

const NAME_OPTIONS = { maxLength: 300 };

/** A check name typed on the command line, safe for a terminal. */
function safeName(name: string): string {
  return toSafeText(name, NAME_OPTIONS);
}

/** The line that says how the total changes what Tulis shows. */
function totalLine(total: number): string {
  if (total >= DISMISSALS_TO_HIDE) {
    return `Your team has dismissed it ${formatPlural(total, "time")}, so Tulis no longer shows these flags.`;
  }
  return `Your team has dismissed it ${formatPlural(total, "time")}, so its flags show as less sure. At ${formatCount(DISMISSALS_TO_HIDE)}, Tulis stops showing them.`;
}

/** The three lines printed after a dismissal is saved. `total` is the team's total. */
export function dismissSavedMessages(
  check: string,
  total: number,
  fileName: string,
): string[] {
  const plain = toSafeText(plainCheckName(check), NAME_OPTIONS);
  return [
    `Tulis saved your dismissal of "${plain}" (${safeName(check)}).`,
    totalLine(total),
    `Saved in .tulis/decisions/${toSafeText(fileName, NAME_OPTIONS)}. Commit that file to share it with your team.`,
  ];
}

export function dismissNoWriterNameMessage(): string {
  return `Tulis couldn't save this dismissal because your git user name isn't set. Set it with git config --global user.name "Your Name" and dismiss again.`;
}

export function dismissUnknownNameMessage(name: string): string {
  return `Tulis doesn't know a check named "${safeName(name)}". Copy the name from the "Check name:" line of a flag in tulis check.`;
}

/** Why a check with a term the team chose can't be dismissed. */
export function dismissTeamChoiceMessage(name: string, term: string): string {
  return `Your team chose "${toSafeText(term, NAME_OPTIONS)}" for this check, so dismissing it won't hide its flags. To change that, edit the "preferred" line in .tulis/variants.yaml. To skip one place on a page, put <!-- tulis-ignore ${safeName(name)} --> above it.`;
}

export function dismissRefusedMessage(fileName: string): string {
  return `Tulis can't save to .tulis/decisions/${toSafeText(fileName, NAME_OPTIONS)} because the file has problems (listed above). Fix them and dismiss again.`;
}
