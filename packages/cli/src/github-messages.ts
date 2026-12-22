/** The wording of `tulis check --format github`: one short line per note. */
import { toSafeText, type CheckVerdict } from "@tulis/pena";
import { formatCount } from "./format.js";
import { checkSummaryMessage, safeValueText } from "./messages.js";

const REWRITE_OPTIONS = { maxLength: 300 };

/** The title of the note for one check. */
export function githubTitleMessage(checkId: string): string {
  return `Tulis ${toSafeText(checkId)}`;
}

/** What the docs do and what this page does, for a flag of one check. */
export function githubCheckMessage(
  dimension: string,
  found: string,
  winner: string,
  verdict: CheckVerdict,
): string {
  const isWord = dimension.startsWith("term.");
  const one = isWord ? "writes" : "uses";
  const many = isWord ? "write" : "use";
  const wrote = safeValueText(dimension, found);
  const style = safeValueText(dimension, winner);
  if (verdict.teamChoice !== undefined) {
    return `Your team chose ${style}. This page ${one} ${wrote}`;
  }
  const { decision, scope } = verdict;
  const docsOf = (value: string): number =>
    decision.values.find((entry) => entry.value === value)?.docs ?? 0;
  const type =
    scope.kind === "doc-type" ? ` "${toSafeText(scope.docType)}"` : "";
  const styleDocs = docsOf(winner);
  const start = `${formatCount(styleDocs)}${type} ${styleDocs === 1 ? `doc ${one}` : `docs ${many}`} ${style}`;
  const foundDocs = docsOf(found);
  if (foundDocs === 0) {
    return `${start}. This page ${one} ${wrote}`;
  }
  return `${start}, ${formatCount(foundDocs)} ${foundDocs === 1 ? one : many} ${wrote}`;
}

/** How many docs write the suggested sentence, and the sentence. */
export function githubRewriteMessage(rewrite: string, docs: number): string {
  const verb = docs === 1 ? "writes" : "write";
  return `${formatCount(docs)} of your docs ${verb} this kind of sentence this way: "${toSafeText(rewrite, REWRITE_OPTIONS)}"`;
}

/**
 * The last line: what was checked and found, and a word about GitHub's limit
 * when one kind of note has more than it shows.
 */
export function githubSummaryMessage(
  checked: number,
  places: number,
  notChecked: number,
  overLimit: boolean,
): string {
  const limit = overLimit
    ? " GitHub may show only the first 10 of each kind on the pull request."
    : "";
  return `${checkSummaryMessage(checked, places, notChecked)}${limit}`;
}
