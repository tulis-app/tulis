import {
  MAX_IGNORE_CHECKS,
  plainDimensionName,
  plainValueLabel,
  TEMPLATE_REWRITE_CHECK,
  toSafeText,
  type BaseCommitProblem,
  type CheckVerdict,
  type EvidenceLine,
  type GitSetupError,
  type HistoryPassResult,
  type HistorySkipReason,
  type HouseStyleReport,
  type Confidence,
  type IndexedDoc,
  type IndexProgress,
  type IndexStats,
  type IgnoreWarning,
  type IndexWarning,
  type Observation,
  type NoProdRefError,
  type ProdRef,
  type TeamFileUseError,
  type UndecidedCheck,
  type WholeFileReason,
} from "@tulis/pena";
import { commandArgument } from "./command-argument.js";
import type {
  CheckFileProblem,
  CheckWarning,
  LinesChecked,
  NotCheckedReason,
} from "./commands/check-result.js";
import {
  formatCount,
  formatPlural,
  formatSeconds,
  formatSize,
  shortCommit,
  shortRef,
} from "./format.js";
import { labelledLines, type Cell } from "./layout.js";
import { PLAIN_STYLE, type Style } from "./style.js";

export const REF_OPTIONS = { maxLength: 300 };

/** A repo path, safe for a terminal. */
export function safePath(path: string): string {
  return toSafeText(path, REF_OPTIONS);
}

/** A ref shown short and safe for a terminal. */
function safeRef(ref: string): string {
  return toSafeText(shortRef(ref), REF_OPTIONS);
}

export function notGitRepoMessage(
  gitSaid: string | undefined,
  style: Style = PLAIN_STYLE,
): string {
  const first = "Not a git repo. Run Tulis inside your docs repo.";
  if (gitSaid === undefined) {
    return first;
  }
  return `${first}\n${style.dim(`git: ${toSafeText(gitSaid, REF_OPTIONS)}`)}`;
}

export function noProdRefMessage(error: NoProdRefError): string {
  const branch = toSafeText(error.branch);
  // git allows names that a shell would run, so the command has its own rule.
  const typed = commandArgument(error.branch, "<branch>");
  return `Can't find your prod branch, ${branch}. Run git fetch origin ${typed}, or set prodBranch in .tulis/config.yaml.`;
}

export function gitMissingMessage(error: GitSetupError): string {
  return toSafeText(error.message, { maxLength: 500 });
}

/** Pena builds this message from safe parts, one line per problem. */
export function teamFileMessage(error: TeamFileUseError): string {
  return error.message;
}

export function unexpectedErrorMessage(error: unknown): string {
  const text = error instanceof Error ? error.message : String(error);
  return `Unexpected error: ${toSafeText(text)}`;
}

/** " (<message>)" when there is a message, otherwise nothing. */
function detailPart(message: string | undefined): string {
  return message === undefined ? "" : ` (${toSafeText(message)})`;
}

/** " at line 12, column 4" for the parts given; a column alone shows nothing. */
function positionPart(
  line: number | undefined,
  column: number | undefined,
): string {
  if (line === undefined) {
    return "";
  }
  const columnPart =
    column === undefined ? "" : `, column ${formatCount(column)}`;
  return ` at line ${formatCount(line)}${columnPart}`;
}

type WarningOf<K extends IndexWarning["kind"]> = Extract<
  IndexWarning,
  { readonly kind: K }
>;

function skippedEntryReason(warning: WarningOf<"skipped-entry">): string {
  switch (warning.reason) {
    case "symlink":
      return "it's a link to another file";
    case "submodule":
      return "it belongs to a git submodule";
    case "unsafe-path":
      return "unsafe characters in its name";
  }
}

function skippedDocReason(warning: WarningOf<"skipped-doc">): string {
  switch (warning.reason) {
    case "invalid-mdx":
      return `MDX error${positionPart(warning.line, warning.column)}${detailPart(warning.message)}`;
    case "too-deep":
      return "lists or quotes nested too deeply";
    case "preparation-error":
      return `can't be read${detailPart(warning.message)}`;
    case "time-limit":
      return "took too long to read, will retry next time";
  }
}

function extractorProblemMessage(
  path: string,
  warning: WarningOf<"extractor-problem">,
): string {
  const start = `Some results missing for ${path}: check ${toSafeText(warning.extractorId)}`;
  switch (warning.problem) {
    case "threw":
      return `${start} failed`;
    case "bad-finding":
      return `${start} gave ${formatPlural(warning.count, "unusable result")}`;
    case "too-many":
      return `${start} went ${formatCount(warning.count)} over the limit for one page`;
  }
}

export function indexWarningMessage(
  warning: IndexWarning,
  maxFileSize: number,
): string {
  const path = safePath(warning.path);
  const start = `Skipped ${path}:`;
  switch (warning.kind) {
    case "skipped-entry":
      return `${start} ${skippedEntryReason(warning)}`;
    case "undecodable-name":
      return `${start} git can't read its name`;
    case "too-large":
      return `${start} ${formatSize(warning.size)}, over the ${formatSize(maxFileSize)} limit (maxFileSize in .tulis/config.yaml)`;
    case "missing-blob":
      return `${start} its content isn't in this partial clone`;
    case "skipped-doc":
      return `${start} ${skippedDocReason(warning)}`;
    case "extractor-problem":
      return extractorProblemMessage(path, warning);
  }
}

export function moreWarningsMessage(count: number): string {
  return `+ ${formatPlural(count, "more warning")}`;
}

export function unmatchedDisabledMessage(id: string): string {
  return `Note: .tulis/variants.yaml turns off "${toSafeText(id)}", but there is no built-in group with that name.`;
}

export function unusedPreferenceMessage(id: string): string {
  return `Note: .tulis/variants.yaml picks a term for "${toSafeText(id)}", but no built-in group with that name is in use.`;
}

export function progressMessage(progress: IndexProgress): string {
  return `Reading docs: ${formatCount(progress.done)} of ${formatCount(progress.total)}`;
}

/**
 * How many of the docs that were read are copies of an earlier one. The
 * `sameContent` count can't be used: it holds copies of skipped docs too, and
 * those are already in `skipped`.
 */
function countReadCopies(docs: readonly IndexedDoc[]): number {
  const read = docs.filter((doc) => doc.outcome === "analysed");
  return read.length - new Set(read.map((doc) => doc.blobId)).size;
}

/** Why some docs were left out, or undefined when none were. */
function leftOutText(stats: IndexStats, copies: number): string | undefined {
  // `skipped` counts the docs that are not English too.
  const counts: readonly (readonly [number, string])[] = [
    [stats.tooLarge, "too large"],
    [copies, copies === 1 ? "copy of another doc" : "copies of another doc"],
    [stats.nonEnglish, "not English"],
    [stats.skipped - stats.nonEnglish, "skipped"],
    [stats.missing, "missing"],
  ];
  const parts = counts
    .filter(([count]) => count > 0)
    .map(([count, reason]) => `${formatCount(count)} ${reason}`);
  return parts.length === 0 ? undefined : parts.join(", ");
}

export interface IndexSummaryInput {
  readonly prod: ProdRef;
  /** Already formatted, for example "3 days ago". */
  readonly prodAge: string;
  readonly stats: IndexStats;
  readonly docs: readonly IndexedDoc[];
  readonly elapsedMs: number;
  /** What was read of the history: `historyReadValue` and its neighbours. */
  readonly edits: Cell;
}

/** What `tulis index` prints: a title, then one labelled line for each thing it has to say. */
export function indexSummaryLines(
  input: IndexSummaryInput,
  style: Style = PLAIN_STYLE,
): string[] {
  const { prod, prodAge, stats, elapsedMs, edits } = input;
  const copies = countReadCopies(input.docs);
  // Every doc is either read or left out, so the two lines add up to the title.
  const read =
    stats.docs - stats.tooLarge - copies - stats.skipped - stats.missing;
  const branch = toSafeText(prod.branch, REF_OPTIONS);
  const ref =
    shortRef(prod.ref) === prod.branch ? "" : ` (${safeRef(prod.ref)})`;
  const commit = `${toSafeText(shortCommit(prod.commit))}${ref}, ${prodAge}`;
  const leftOut = leftOutText(stats, copies);
  const row = (label: string, values: readonly Cell[]) => ({
    label: { text: label, paint: style.dim },
    values,
  });
  return [
    style.bold(
      `Indexed ${formatPlural(stats.docs, "doc")} on ${branch} in ${formatSeconds(elapsedMs)}`,
    ),
    "",
    ...labelledLines([
      row("Commit", [{ text: commit }]),
      row("Read", [{ text: formatPlural(read, "doc") }]),
      row("Left out", leftOut === undefined ? [] : [{ text: leftOut }]),
      row("Edits", [edits]),
    ]),
  ];
}

/** Checks with no clear style. A chosen term decides its check, so it is not one. */
export function reportNoClearChecks(
  report: HouseStyleReport,
): readonly HouseStyleReport["repo"]["dimensions"][number][] {
  return report.repo.dimensions.filter(
    (dimension) =>
      dimension.status === "no-clear-convention" &&
      dimension.teamChoice === undefined,
  );
}

/** "House style on main" */
export function reportTitleMessage(branch: string): string {
  return `House style on ${toSafeText(branch, REF_OPTIONS)}`;
}

/** "336 conventions from 3,158 docs" */
function reportCountPhrase(report: HouseStyleReport): string {
  return `${formatPlural(report.conventionCount, "convention")} from ${formatPlural(report.totals.analysedDocs, "doc")}`;
}

/** The counts, then how many checks are split when any are. */
export function reportCountsMessage(report: HouseStyleReport): string {
  const noClear = reportNoClearChecks(report).length;
  const split =
    noClear === 0
      ? ""
      : ` ${formatPlural(noClear, "more check")} ${noClear === 1 ? "has" : "have"} no clear style.`;
  return `${reportCountPhrase(report)}.${split}`;
}

export function reportTooFewDocsMessage(found: number, needed: number): string {
  return `Too few docs to learn from: found ${formatCount(found)}, need ${formatCount(needed)}.`;
}

export const REPORT_HEADINGS = {
  houseStyle: "House style",
  share: "Share",
  docs: "Docs",
} as const;

export const REPORT_WORDING_TITLE = "Wording";
export const REPORT_NO_CLEAR_TITLE = "No clear style";
export const REPORT_CHOSEN_TITLE = "Chosen by your team";

export function reportMoreMessage(count: number): string {
  return `+ ${formatCount(count)} more`;
}

/** How far the docs have come in using a term the team chose. */
export function reportTeamTermMessage(
  term: HouseStyleReport["teamTerms"][number],
): string {
  if (term.settled) {
    return "followed";
  }
  const place = term.places.find((each) => each.docs > 0);
  return place === undefined
    ? "not used yet"
    : `${formatCount(place.termDocs)} of ${formatPlural(place.docs, "doc")}`;
}

export const REPORT_FOOTER_LABEL = "Everything, with examples and doc types: ";
export const REPORT_FOOTER_COMMAND = "tulis report --format markdown";

export interface ReportSummaryInput {
  readonly report: HouseStyleReport;
  readonly prodAge: string;
}

/** The one line on stderr beside a saved Markdown or JSON report. */
export function reportSummaryMessage(input: ReportSummaryInput): string {
  const { report, prodAge } = input;
  const { branch, commit } = report.prod;
  return `${reportCountPhrase(report)} on ${toSafeText(branch, REF_OPTIONS)}, ${prodAge} (${toSafeText(shortCommit(commit))})`;
}

export function missingFolderMessage(): string {
  return "Can't open the current folder. It may have been moved or deleted.";
}

/** For a folder given on the command line, as typed. */
export function missingNamedFolderMessage(folder: string): string {
  return `Can't open the folder ${toSafeText(folder, REF_OPTIONS)}.`;
}

// ---- tulis check ----

const MAX_EVIDENCE_CHARACTERS = 100;
const MAX_LINE_ENTRIES = 5;
/** A run of at least this many lines is written as "17 to 20". */
const MIN_LINE_RUN = 3;
const EVIDENCE_OPTIONS = { maxLength: 300 };

/** The writer-facing name of the sentence rewrite check. */
export const REWRITE_CHECK_NAME = "Common sentence pattern";

/** The check's plain name, raw: "Wording: Sign in" for a term, else its label. */
export function plainCheckName(dimension: string): string {
  if (dimension === TEMPLATE_REWRITE_CHECK) {
    return REWRITE_CHECK_NAME;
  }
  return plainDimensionName(dimension);
}

/** A value as the writer reads it: a style name as is, the docs' own words in quotes. */
export function safeValueText(dimension: string, value: string): string {
  const label = plainValueLabel(dimension, value);
  const text = toSafeText(label.text);
  return label.quoted ? `"${text}"` : text;
}

/** "8 strong, 2 hints", leaving out a zero. */
function levelCounts(strong: number, hints: number): string {
  const parts = [
    strong > 0 ? `${formatCount(strong)} strong` : undefined,
    hints > 0 ? formatPlural(hints, "hint") : undefined,
  ];
  return parts.filter((part) => part !== undefined).join(", ");
}

/** "10 flags: 8 strong, 2 hints." */
export function checkCountsMessage(strong: number, hints: number): string {
  const total = strong + hints;
  return total === 0
    ? "No flags."
    : `${formatPlural(total, "flag")}: ${levelCounts(strong, hints)}.`;
}

/** Which lines were looked at. */
export function checkScopeMessage(linesChecked: LinesChecked): string {
  switch (linesChecked.kind) {
    case "changed":
      return "Changed lines checked.";
    case "new-file":
      return "New page, every line checked.";
    case "whole-page":
    case "whole-page-fallback":
      return "Whole page checked.";
  }
}

export function checkLineMessage(line: number): string {
  return `Line ${formatCount(line)}`;
}

export function checkLevelMessage(level: "strong" | "hint"): string {
  return level === "strong" ? "Strong" : "Hint";
}

/** The labels under a flag. */
export const CHECK_LABELS = {
  youWrote: "You wrote",
  houseStyle: "House style",
  suggestion: "Suggestion",
  usedIn: "Used in",
  editors: "Editors",
  dismissed: "Dismissed",
  examples: "Examples",
} as const;

/** A sentence of the writer's, or the one suggested for it. */
export function checkSentenceText(text: string): string {
  return toSafeText(text, EVIDENCE_OPTIONS);
}

export const TEAM_CHOICE_NOTE = "chosen by your team";

/** Said after the counts when the page has a doc type but they came from all docs. */
export const ALL_DOC_TYPES_NOTE = "(all doc types)";

export function usesAllDocTypes(
  verdict: CheckVerdict,
  pageDocType: string | undefined,
): boolean {
  const { scope } = verdict;
  return (
    pageDocType !== undefined &&
    scope.kind === "repo" &&
    scope.reason !== "no-doc-type"
  );
}

/** '130 of 143 "ci" docs', or "55 of 56 docs" for the whole repo. */
export function checkUsedInMessage(
  verdict: CheckVerdict,
  winner: string,
): string {
  const { decision, scope } = verdict;
  const winnerDocs =
    decision.values.find((entry) => entry.value === winner)?.docs ?? 0;
  const type =
    scope.kind === "doc-type" ? ` "${toSafeText(scope.docType)}"` : "";
  const docWord = decision.docs === 1 ? "doc" : "docs";
  return `${formatCount(winnerDocs)} of ${formatCount(decision.docs)}${type} ${docWord}`;
}

/** How editors have been changing one wording to the house style. */
export function checkEditorsMessage(
  fix: NonNullable<Confidence["historyFix"]>,
  dimension: string,
): string {
  const from = safeValueText(dimension, fix.from);
  const to = safeValueText(dimension, fix.to);
  return `changed ${from} to ${to} in ${formatPlural(fix.commits, "commit")}`;
}

export function checkDismissedMessage(times: number): string {
  return formatPlural(times, "time");
}

/** How many docs write a suggested sentence. */
export function checkDocsMessage(docs: number): string {
  return formatPlural(docs, "doc");
}

/** The text cut to 100 characters (97 and "..."), counted in code points. */
function cutEvidence(text: string): string {
  const characters = Array.from(text);
  if (characters.length <= MAX_EVIDENCE_CHARACTERS) {
    return text;
  }
  return `${characters.slice(0, MAX_EVIDENCE_CHARACTERS - 3).join("")}...`;
}

/** The line number has no comma, so a terminal can open "path:line". */
export function checkExampleMessage(line: EvidenceLine): string {
  return `${safePath(line.file)}:${String(line.line)}  "${toSafeText(cutEvidence(line.text), EVIDENCE_OPTIONS)}"`;
}

export const NOT_JUDGED_HEADING = "Not judged, your docs are split";

/** "Line 22", "Lines 12, 30", "Lines 17 to 20", then ", and 3 more" lines. */
export function notJudgedLinesMessage(lines: readonly number[]): string {
  const sorted = [...lines].sort((a, b) => a - b);
  const runs: { first: number; last: number }[] = [];
  for (const line of sorted) {
    const run = runs.at(-1);
    if (run !== undefined && line === run.last + 1) {
      run.last = line;
    } else {
      runs.push({ first: line, last: line });
    }
  }
  const entries = runs.flatMap(({ first, last }) => {
    const size = last - first + 1;
    if (size >= MIN_LINE_RUN) {
      return [{ text: `${formatCount(first)} to ${formatCount(last)}`, size }];
    }
    return Array.from({ length: size }, (_, i) => ({
      text: formatCount(first + i),
      size: 1,
    }));
  });
  if (entries.length === 0) {
    return "";
  }
  const shown = entries.slice(0, MAX_LINE_ENTRIES);
  const more =
    sorted.length - shown.reduce((sum, entry) => sum + entry.size, 0);
  const rest = more > 0 ? `, and ${formatCount(more)} more` : "";
  const word = sorted.length === 1 ? "Line" : "Lines";
  return `${word} ${shown.map((entry) => entry.text).join(", ")}${rest}`;
}

/** "22 docs Title case, 3 Upper case, 1 other style". */
export function notJudgedCountsMessage(check: UndecidedCheck): string {
  const { dimension, decision } = check.verdict;
  const [first, second] = decision.values;
  if (first === undefined) {
    return "no clear style";
  }
  const parts = [
    `${formatPlural(first.docs, "doc")} ${safeValueText(dimension, first.value)}`,
  ];
  if (second !== undefined) {
    parts.push(
      `${formatCount(second.docs)} ${safeValueText(dimension, second.value)}`,
    );
    const others = decision.values.length - 2 + decision.otherValues;
    if (others > 0) {
      parts.push(formatPlural(others, "other style"));
    }
  }
  return parts.join(", ");
}

/** The unique lines of a check's observations, in order. */
export function observationLines(
  observations: readonly Observation[],
): number[] {
  const lines: number[] = [];
  for (const observation of observations) {
    if (!lines.includes(observation.line)) {
      lines.push(observation.line);
    }
  }
  return lines;
}

/** Why a page was not checked, as one line. The path is printed apart. */
export function notCheckedMessage(reason: NotCheckedReason): string {
  return `Not checked: ${notCheckedReasonText(reason)}.`;
}

function notCheckedReasonText(reason: NotCheckedReason): string {
  switch (reason.kind) {
    case "not-markdown":
      return "not a Markdown page";
    case "not-in-docs-set":
      return "outside your docs set (include and exclude in .tulis/config.yaml)";
    case "too-large":
      return `${formatSize(reason.size)}, over the ${formatSize(reason.limit)} limit (maxFileSize in .tulis/config.yaml)`;
    case "skipped":
      break;
  }
  const { analysis } = reason;
  switch (analysis.reason) {
    case "non-english":
      return "doesn't look like English";
    case "invalid-mdx": {
      const where =
        analysis.line === undefined
          ? ""
          : ` on line ${formatCount(analysis.line)}`;
      const detail =
        analysis.message === undefined
          ? ""
          : ` (${toSafeText(analysis.message)})`;
      return `MDX error${where}${detail}`;
    }
    case "too-deep":
      return "Markdown nested too deeply";
    case "preparation-error":
      return "can't be read";
    case "time-limit":
      return "took too long to read";
  }
}

export function wholePageFallbackMessage(
  reason: WholeFileReason,
  prodBranch: string,
  file: string,
  baseGiven: boolean,
): string {
  const branch = toSafeText(prodBranch, REF_OPTIONS);
  const compared = baseGiven ? "in the base" : `on ${branch}`;
  return `Whole page checked: ${wholePageReasonText(reason, branch, compared, safePath(file))}.`;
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

export function checkWarningMessage(
  warning: CheckWarning,
  prodBranch: string,
  file: string,
): string {
  const branch = toSafeText(prodBranch, REF_OPTIONS);
  switch (warning.kind) {
    case "prod-copy-unavailable": {
      const why = {
        "missing-object": "this clone doesn't have that version",
        "too-large": "that version is over the size limit",
        skipped: "that version was skipped when read",
      }[warning.problem];
      return `Note: ${safePath(file)} on ${branch} still counts toward your house style, because ${why}.`;
    }
    case "evidence-docs-unavailable":
      return `Note: ${formatPlural(warning.count, "doc")} missing from the cache, so some examples may be too. Run tulis index.`;
    case "ignore-comment":
      return `Line ${formatCount(warning.warning.line)}: ${ignoreCommentText(warning.warning.code)}`;
    case "more-ignore-comments":
      return `+ ${formatPlural(warning.count, "more ignore comment problem")}`;
  }
}

/** The last line after several pages, and after the GitHub notes. */
export function checkSummaryMessage(counts: {
  readonly checked: number;
  readonly notChecked: number;
  readonly strong: number;
  readonly hints: number;
}): string {
  const { checked, notChecked, strong, hints } = counts;
  const total = strong + hints;
  const parts = [
    `${formatCount(checked)} checked`,
    notChecked > 0 ? `${formatCount(notChecked)} not checked` : undefined,
    total === 0
      ? "no flags"
      : `${formatPlural(total, "flag")} (${levelCounts(strong, hints)})`,
  ];
  const pages = formatPlural(checked + notChecked, "page");
  return `${pages}: ${parts.filter((part) => part !== undefined).join(", ")}`;
}

/** A warning line about one page, when the run has several. */
export function pageLineMessage(file: string, line: string): string {
  return `${safePath(file)}: ${line}`;
}

/** Why the examples may not come from the newest docs. True for the whole run. */
export function evidenceHistoryMessage(
  status: "limited" | "unavailable",
): string {
  return status === "limited"
    ? "Note: past edits not fully read in time, so examples may be older."
    : "Note: past edits can't be read, so examples are picked by folder.";
}

export function shallowCloneMessage(): string {
  return "Note: shallow clone, so past edits weren't used. Fetch the full history for surer results (fetch-depth: 0 in GitHub Actions).";
}

/** Why the commit or branch given with --base can't be used. */
export function baseCommitErrorMessage(
  reason: BaseCommitProblem,
  typed: string,
): string {
  const name = toSafeText(typed, REF_OPTIONS);
  switch (reason) {
    case "bad-name":
      return `--base takes a commit ID or branch name, not "${name}".`;
    case "not-found":
      return `Can't find the commit or branch "${name}". In a shallow clone, fetch it first.`;
  }
}

export function checkFileErrorMessage(
  problem: CheckFileProblem,
  argument: string,
): string {
  const arg = safePath(argument);
  switch (problem) {
    case "missing":
      return `Can't find ${arg}.`;
    case "not-a-file":
      return `${arg} isn't a file.`;
    case "link":
      return `${arg} is a link or in a linked folder. Use the real file's path.`;
    case "outside-repo":
      return `${arg} is outside this repo.`;
    case "bad-name":
      return `Can't check ${arg}: unsafe characters in its name.`;
  }
}

// ---- tulis discover ----

/** A review file path as the user typed it, safe for a terminal. */
function safeFilePath(path: string): string {
  return toSafeText(path, REF_OPTIONS);
}

export function reviewFileProblemsMessage(path: string): string {
  return `Not saved: ${safeFilePath(path)} has problems:`;
}

/** One problem in the review file: "  Line 4: <message>" or "  <message>". */
export function reviewFileProblemLine(issue: {
  readonly line?: number | undefined;
  readonly message: string;
}): string {
  const message = toSafeText(issue.message, REF_OPTIONS);
  return issue.line === undefined
    ? `  ${message}`
    : `  Line ${formatCount(issue.line)}: ${message}`;
}

export function reviewFileErrorMessage(path: string, reason: string): string {
  return `Can't use ${safeFilePath(path)}: ${toSafeText(reason, REF_OPTIONS)}`;
}

export function sameRepoMessage(folder: string, earlier: string): string {
  return `${safeFilePath(folder)} and ${safeFilePath(earlier)} are in the same repo, read once.`;
}

export function repoTruncatedMessage(name: string): string {
  return `${toSafeText(name, REF_OPTIONS)}: very large, some words not counted.`;
}

export function discoverFoundMessage(groups: number, repos: number): string {
  const repoText = formatPlural(repos, "repo");
  return groups === 0
    ? `Found no words spelled more than one way in ${repoText}.`
    : `${formatPlural(groups, "word group")} spelled more than one way, in ${repoText}`;
}

export function discoverNotFoundMessage(count: number): string {
  return count === 1
    ? "1 earlier decision had no match. It stays at the end of the file."
    : `${formatCount(count)} earlier decisions had no match. They stay at the end of the file.`;
}

export interface DiscoverSummaryInput {
  readonly groups: number;
  readonly repos: readonly {
    readonly name: string;
    readonly docs: number;
    readonly skipped: number;
  }[];
  /** The review file as typed. */
  readonly path: string;
  /** Earlier decisions kept in the file. */
  readonly kept: number;
  /** Earlier decisions with no match this time. */
  readonly notFound: number;
  /** Whether any group still needs accept or reject. */
  readonly undecided: boolean;
}

/** What `tulis discover` prints at the end. */
export function discoverSummaryLines(
  input: DiscoverSummaryInput,
  style: Style = PLAIN_STYLE,
): string[] {
  const { groups, repos, path, kept, notFound, undecided } = input;
  const row = (label: string, values: readonly Cell[]) => ({
    label: { text: label, paint: style.dim },
    values,
  });
  const read = repos.map((repo) => {
    const skipped =
      repo.skipped > 0 ? `, ${formatCount(repo.skipped)} skipped` : "";
    return {
      text: `${toSafeText(repo.name, REF_OPTIONS)}, ${formatPlural(repo.docs, "doc")}${skipped}`,
    };
  });
  const keptText =
    kept > 0 ? ` (${formatPlural(kept, "earlier decision")} kept)` : "";
  return [
    style.bold(discoverFoundMessage(groups, repos.length)),
    "",
    ...labelledLines([
      row("Read", read),
      row("Saved in", [{ text: `${safeFilePath(path)}${keptText}` }]),
      row(
        "Next",
        undecided
          ? [{ text: "write accept or reject for each group in that file" }]
          : [],
      ),
    ]),
    ...(notFound > 0 ? ["", discoverNotFoundMessage(notFound)] : []),
  ];
}

/** The line shown on a terminal while the history pass runs. */
export function historyStatusMessage(): string {
  return "Reading past edits";
}

/** The "Edits" value after a finished history pass. */
export function historyReadValue(
  result: Extract<HistoryPassResult, { kind: "read" }>,
): Cell {
  if (result.continued && result.commitsListed === 0) {
    return { text: "up to date" };
  }
  const { commitsListed, groupSwaps } = result;
  const newest = result.reachedLimit ? "newest " : "";
  const noun = result.continued ? "new commit" : "commit";
  const commits = `${newest}${formatPlural(commitsListed, noun)}`;
  if (groupSwaps === 0) return { text: commits };
  const swaps = formatPlural(groupSwaps, "word swap");
  return { text: `${commits}, ${swaps} in your word groups` };
}

/** The "Edits" value when the history pass is skipped. */
export function historySkippedValue(
  reason: HistorySkipReason,
  style: Style = PLAIN_STYLE,
): Cell {
  if (reason === "partial-clone") {
    return { text: "not read, this is a partial clone" };
  }
  const note = "not read, this is a shallow clone. To include them: ";
  return {
    text: `${note}git fetch --unshallow`,
    paint: (text) => note + style.accent(text.slice(note.length)),
  };
}

/** The reason in a failure warning: the error's message as one safe line, without a final full stop. */
function failureReason(error: unknown): string {
  const fallback = "something unexpected went wrong";
  const raw = error instanceof Error ? error.message : fallback;
  const safe = toSafeText(raw, REF_OPTIONS);
  const trimmed = safe.endsWith(".") ? safe.slice(0, -1) : safe;
  return trimmed.trim() === "" ? fallback : trimmed;
}

/** The "Edits" value when the history pass fails. */
export function historyFailedValue(error: unknown): Cell {
  return { text: `not read (${failureReason(error)}). The index is saved.` };
}

/** The warning when the suggested word pairs can't be saved, printed on stderr. */
export function pendingFailedMessage(error: unknown): string {
  return `Couldn't save the suggested word pairs (${failureReason(error)}). The index is saved.`;
}
