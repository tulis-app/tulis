/** The wording of `tulis check --format github`: one short line per note. */
import {
  toSafeText,
  type CheckVerdict,
  TEAM_CHOICE_NOTE,
  checkDocsMessage,
  checkUsedInMessage,
  plainCheckName,
  safeValueText,
} from "@tulis/pena";
import { checkSummaryMessage } from "./messages.js";

const REWRITE_OPTIONS = { maxLength: 300 };

/** The title of the note for one check. */
export function githubTitleMessage(checkId: string): string {
  return `Tulis: ${toSafeText(plainCheckName(checkId))} (${toSafeText(checkId)})`;
}

/** The house style and how many docs follow it, for a flag of one check. */
export function githubCheckMessage(
  dimension: string,
  winner: string,
  verdict: CheckVerdict,
): string {
  const why =
    verdict.teamChoice === undefined
      ? checkUsedInMessage(verdict, winner)
      : TEAM_CHOICE_NOTE;
  return `House style: ${safeValueText(dimension, winner)} (${why})`;
}

/** The suggested sentence and how many docs write it that way. */
export function githubRewriteMessage(rewrite: string, docs: number): string {
  return `House style: ${toSafeText(rewrite, REWRITE_OPTIONS)} (${checkDocsMessage(docs)})`;
}

/**
 * The last line: what was checked and found, and a word about GitHub's limit
 * when one kind of note has more than it shows.
 */
export function githubSummaryMessage(
  counts: Parameters<typeof checkSummaryMessage>[0],
  overLimit: boolean,
): string {
  const limit = overLimit
    ? ". GitHub may show only the first 10 of each kind on the pull request."
    : "";
  return `${checkSummaryMessage(counts)}${limit}`;
}
