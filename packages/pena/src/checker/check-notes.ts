/**
 * The words for the smaller warnings about a checked page and the team files,
 * so that every place that shows one says the same thing.
 */
import { toSafeText } from "../git/safe-text.js";
import { MAX_IGNORE_CHECKS } from "../markdown/ignore-comment.js";
import type { IgnoreWarning } from "../markdown/ignored-ranges.js";
import { formatPlural, formatCount } from "../report/format-count.js";
import type { ProdCopyProblem, WholeFileReason } from "./scope-model.js";

const NAME_OPTIONS = { maxLength: 300 };

/** Why the whole page was checked when only the changed lines were asked for. */
export function wholePageFallbackMessage(
  reason: WholeFileReason,
  prodBranch: string,
  file: string,
  baseGiven: boolean,
): string {
  const branch = toSafeText(prodBranch, NAME_OPTIONS);
  const compared = baseGiven ? "in the base" : `on ${branch}`;
  const page = toSafeText(file, NAME_OPTIONS);
  return `Whole page checked: ${wholePageReasonText(reason, branch, compared, page)}.`;
}

function wholePageReasonText(
  reason: WholeFileReason,
  branch: string,
  compared: string,
  page: string,
): string {
  switch (reason) {
    case "no-head":
      return "your branch has no commits yet";
    case "no-merge-base":
      return `can't find where your branch left ${branch} (common in a shallow clone)`;
    case "base-not-a-file":
      return `${page} wasn't a normal file ${compared}`;
    case "base-too-large":
      return `the version ${compared} is over the size limit`;
    case "base-missing-object":
      return `this clone doesn't have the version ${compared}`;
    case "too-many-changes":
      return "too many changes to compare";
  }
}

/** The page's prod copy still counts, because it could not be read again. */
export function prodCopyUnavailableMessage(
  problem: ProdCopyProblem,
  prodBranch: string,
  file: string,
): string {
  const why = {
    "missing-object": "this clone doesn't have that version",
    "too-large": "that version is over the size limit",
    skipped: "that version was skipped when read",
  }[problem];
  const page = toSafeText(file, NAME_OPTIONS);
  const branch = toSafeText(prodBranch, NAME_OPTIONS);
  return `Note: ${page} on ${branch} still counts toward your house style, because ${why}.`;
}

function ignoreCommentText(code: IgnoreWarning["code"]): string {
  switch (code) {
    case "unknown-form":
      return "unknown ignore comment, no effect. Use tulis-ignore, tulis-ignore-start or tulis-ignore-end.";
    case "bad-check-id":
      return "wrong check name in the ignore comment, no effect. Names look like term.sign-in.";
    case "too-many-checks":
      return `ignore comment names more than ${String(MAX_IGNORE_CHECKS)} checks, no effect.`;
    case "end-with-checks":
      return "tulis-ignore-end can't name checks, no effect.";
    case "too-long":
      return "ignore comment too long, no effect.";
    case "inline-comment":
    case "not-alone":
      return "ignore comment needs its own line, no effect.";
    case "nothing-to-ignore":
      return "nothing after the ignore comment to ignore.";
    case "unclosed-start":
      return "tulis-ignore-start has no end, so the rest of the page is ignored.";
    case "stray-end":
      return "tulis-ignore-end has no start, no effect.";
  }
}

/** A problem with one ignore comment on the page, with its line. */
export function ignoreCommentMessage(warning: IgnoreWarning): string {
  return `Line ${formatCount(warning.line)}: ${ignoreCommentText(warning.code)}`;
}

/** Ignore comment problems left out after the first ones. */
export function moreIgnoreCommentsMessage(count: number): string {
  return `+ ${formatPlural(count, "more ignore comment problem")}`;
}

/** Any other warnings left out after the first ones. */
export function moreWarningsMessage(count: number): string {
  return `+ ${formatPlural(count, "more warning")}`;
}

export function unmatchedDisabledMessage(id: string): string {
  return `Note: .tulis/variants.yaml turns off "${toSafeText(id)}", but there is no built-in group with that name.`;
}

export function unusedPreferenceMessage(id: string): string {
  return `Note: .tulis/variants.yaml picks a term for "${toSafeText(id)}", but no built-in group with that name is in use.`;
}
