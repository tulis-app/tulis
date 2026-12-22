import {
  MAX_IGNORE_CHECKS,
  plainDimensionLabel,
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
  type IndexFreshness,
  type IndexProgress,
  type IndexStats,
  type IgnoreWarning,
  type IndexWarning,
  type Observation,
  type NoProdRefError,
  type ProdRef,
  type PruneResult,
  type TeamFileUseError,
  type UndecidedCheck,
  type WholeFileReason,
} from "@tulis/pena";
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

export const REF_OPTIONS = { maxLength: 300 };

/** A repo path, safe for a terminal. */
export function safePath(path: string): string {
  return toSafeText(path, REF_OPTIONS);
}

/** A ref shown short and safe for a terminal. */
function safeRef(ref: string): string {
  return toSafeText(shortRef(ref), REF_OPTIONS);
}

/** "a", "a and b", "a, b and c". */
function joinNames(names: readonly string[]): string {
  if (names.length <= 1) {
    return names.join("");
  }
  return `${names.slice(0, -1).join(", ")} and ${names[names.length - 1] ?? ""}`;
}

export function notGitRepoMessage(gitSaid: string | undefined): string {
  const first =
    "Tulis learns from your prod branch in git, and this folder isn't a git repo. Run Tulis from inside a git repo.";
  if (gitSaid === undefined) {
    return first;
  }
  return `${first}\nDetails from git: ${toSafeText(gitSaid, REF_OPTIONS)}`;
}

export function noProdRefMessage(error: NoProdRefError): string {
  const branch = toSafeText(error.branch);
  const tried = joinNames(error.triedRefs.map((ref) => safeRef(ref)));
  const triedSentence = tried === "" ? "" : ` (It looked for ${tried}.)`;
  return `Tulis learns your house style from your prod branch, ${branch}, but couldn't find it in this repo. Download it with "git fetch origin ${branch}", or name another branch with prodBranch in .tulis/config.yaml.${triedSentence}`;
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
  return `Tulis stopped because something went wrong that it didn't expect. Details: ${toSafeText(text)}`;
}

/** " <label> <message>" when there is a message, otherwise nothing. */
function messageSentence(label: string, message: string | undefined): string {
  return message === undefined ? "" : ` ${label} ${toSafeText(message)}`;
}

/** " on line 12, column 4" for the parts given; a column alone shows nothing. */
function positionPart(
  line: number | undefined,
  column: number | undefined,
): string {
  if (line === undefined) {
    return "";
  }
  const columnPart =
    column === undefined ? "" : `, column ${formatCount(column)}`;
  return ` on line ${formatCount(line)}${columnPart}`;
}

type WarningOf<K extends IndexWarning["kind"]> = Extract<
  IndexWarning,
  { readonly kind: K }
>;

function skippedEntryMessage(
  path: string,
  warning: WarningOf<"skipped-entry">,
): string {
  const start = `Tulis skipped ${path} because`;
  switch (warning.reason) {
    case "symlink":
      return `${start} it's a link to another file (a symbolic link). Tulis only reads real files.`;
    case "submodule":
      return `${start} it belongs to another repo inside this one (a git submodule).`;
    case "unsafe-path":
      return `${start} its name has characters Tulis can't use safely.`;
  }
}

function skippedDocMessage(
  path: string,
  warning: WarningOf<"skipped-doc">,
): string {
  const start = `Tulis skipped ${path} because`;
  switch (warning.reason) {
    case "invalid-mdx":
      return `${start} it has an MDX error${positionPart(warning.line, warning.column)}.${messageSentence("The MDX reader said:", warning.message)}`;
    case "too-deep":
      return `${start} it has lists or quotes nested too deeply to read safely.`;
    case "preparation-error":
      return `${start} it couldn't read it.${messageSentence("Details:", warning.message)}`;
    case "time-limit":
      return `${start} it took too long to read. It will try again next time.`;
  }
}

function extractorProblemMessage(
  path: string,
  warning: WarningOf<"extractor-problem">,
): string {
  const start = `Some results for ${path} are missing because one of Tulis's checks`;
  const check = `(Check: ${toSafeText(warning.extractorId)})`;
  switch (warning.problem) {
    case "threw":
      return `${start} hit a problem on it. ${check}`;
    case "bad-finding":
      return `${start} gave ${formatPlural(warning.count, "result")} Tulis couldn't use. ${check}`;
    case "too-many":
      return `${start} found ${formatPlural(warning.count, "more result")} than Tulis keeps for one page. ${check}`;
  }
}

export function indexWarningMessage(
  warning: IndexWarning,
  maxFileSize: number,
): string {
  const path = safePath(warning.path);
  const start = `Tulis skipped ${path} because`;
  switch (warning.kind) {
    case "skipped-entry":
      return skippedEntryMessage(path, warning);
    case "undecodable-name":
      return `${start} git couldn't read the characters in its name.`;
    case "too-large":
      return `${start} it's ${formatSize(warning.size)}, and the limit is ${formatSize(maxFileSize)}. You can raise the limit with maxFileSize in .tulis/config.yaml.`;
    case "missing-blob":
      return `${start} this copy of the repo doesn't have its content. This happens when a repo is cloned without every file (a partial clone).`;
    case "skipped-doc":
      return skippedDocMessage(path, warning);
    case "extractor-problem":
      return extractorProblemMessage(path, warning);
  }
}

export function moreWarningsMessage(count: number): string {
  if (count === 1) {
    return "There is 1 more warning like these that Tulis didn't show.";
  }
  return `There are ${formatCount(count)} more warnings like these that Tulis didn't show.`;
}

export function unmatchedDisabledMessage(id: string): string {
  return `.tulis/variants.yaml turns off a word group called "${toSafeText(id)}", but Tulis has no group with that name, so that line does nothing. Check the spelling against Tulis's built-in word groups.`;
}

export function unusedPreferenceMessage(id: string): string {
  return `.tulis/variants.yaml chooses a term for a built-in word group called "${toSafeText(id)}", but Tulis isn't using a built-in group with that name, so that line does nothing. Check the spelling, or set "preferred" on your own group.`;
}

export function progressMessage(progress: IndexProgress): string {
  return `Reading your docs: ${formatCount(progress.done)} of ${formatCount(progress.total)}`;
}

/** "Took 1.2 s (commit dbf97d4)", with the ref too when it isn't the branch. */
export function tookSentence(
  prod: { readonly branch: string; readonly ref: string; commit: string },
  elapsedMs: number,
): string {
  const refPart =
    shortRef(prod.ref) === prod.branch ? "" : `${safeRef(prod.ref)}, `;
  return `Took ${formatSeconds(elapsedMs)} (${refPart}commit ${toSafeText(shortCommit(prod.commit))}).`;
}

/** "1 was" or "3 were". */
function countWas(n: number): string {
  return `${formatCount(n)} ${n === 1 ? "was" : "were"}`;
}

/** The sentence about docs that were not read normally, or undefined when none. */
function leftOutSentence(stats: IndexStats): string | undefined {
  const parts: string[] = [];
  if (stats.tooLarge > 0) {
    parts.push(`${countWas(stats.tooLarge)} too large`);
  }
  if (stats.missing > 0) {
    const verb = stats.missing === 1 ? "is" : "are";
    parts.push(
      `${formatCount(stats.missing)} ${verb} missing from this copy of the repo`,
    );
  }
  if (stats.sameContent > 0) {
    const copies = stats.sameContent === 1 ? "is a copy" : "are copies";
    parts.push(`${formatCount(stats.sameContent)} ${copies} of another doc`);
  }
  if (stats.skipped > 0) {
    parts.push(`${countWas(stats.skipped)} skipped`);
  }
  return parts.length === 0 ? undefined : `${joinNames(parts)}.`;
}

export interface IndexSummaryInput {
  readonly prod: ProdRef;
  /** Already formatted, for example "3 days ago". */
  readonly prodAge: string;
  readonly stats: IndexStats;
  readonly elapsedMs: number;
}

export function indexSummaryMessage(input: IndexSummaryInput): string {
  const { prod, prodAge, stats, elapsedMs } = input;
  const branch = toSafeText(prod.branch, REF_OPTIONS);
  const sentences = [
    `Tulis read ${formatPlural(stats.docs, "doc")} from your prod branch, ${branch}, as it was ${prodAge}.`,
    `${countWas(stats.analysed)} read fresh and ${countWas(stats.fromCache)} reused from the last run.`,
    leftOutSentence(stats),
    tookSentence(prod, elapsedMs),
  ];
  return sentences.filter((sentence) => sentence !== undefined).join(" ");
}

export function refreshMessage(
  freshness: IndexFreshness,
  stats: IndexStats,
  branch: string,
): string | undefined {
  const name = toSafeText(branch, REF_OPTIONS);
  const reused = `${formatCount(stats.fromCache)} from the last run`;
  switch (freshness) {
    case "unchanged":
      return undefined;
    case "incremental":
      return `Tulis caught up with ${name}: it read ${formatPlural(stats.analysed, "doc")} that changed and reused ${reused}.`;
    case "full":
      return `Tulis read all your docs on ${name} again: ${formatCount(stats.analysed)} read, ${formatCount(stats.fromCache)} reused from the last run.`;
  }
}

export function cacheRebuiltMessage(): string {
  return "Tulis had nothing saved from an earlier run that it could use, so it read every doc this time.";
}

export function prunedMessage(pruned: PruneResult): string | undefined {
  const total = pruned.manifests + pruned.savedIndexes + pruned.blobs;
  if (total === 0) {
    return undefined;
  }
  return `Tulis deleted ${formatPlural(total, "saved file")} it no longer needs.`;
}

export interface ReportSummaryInput {
  readonly report: HouseStyleReport;
  readonly prodAge: string;
  readonly elapsedMs: number;
}

export function reportSummaryMessage(input: ReportSummaryInput): string {
  const { report, prodAge, elapsedMs } = input;
  // A chosen term decides the check, so it is not split.
  const noClear = report.repo.dimensions.filter(
    (dimension) =>
      dimension.status === "no-clear-convention" &&
      dimension.teamChoice === undefined,
  ).length;
  const branch = toSafeText(report.prod.branch, REF_OPTIONS);
  const sentences = [
    `Tulis found ${formatPlural(report.conventionCount, "convention")} in ${formatPlural(report.totals.analysedDocs, "doc")} on ${branch}, as it was ${prodAge}.`,
    noClear > 0
      ? `For ${formatCount(noClear)} more, your docs are split, so there's no clear style.`
      : undefined,
    tookSentence(report.prod, elapsedMs),
  ];
  return sentences.filter((sentence) => sentence !== undefined).join(" ");
}

export function missingFolderMessage(): string {
  return "Tulis can't open the current folder. It may have been moved or deleted.";
}

/** For a folder given on the command line, as typed. */
export function missingNamedFolderMessage(folder: string): string {
  return `Tulis can't open the folder ${toSafeText(folder, REF_OPTIONS)}. Check the name and try again.`;
}

// ---- tulis check ----

const MAX_EVIDENCE_CHARACTERS = 100;
const MAX_NOT_JUDGED_LINES = 5;
const EVIDENCE_OPTIONS = { maxLength: 300 };

/** The writer-facing name of the sentence rewrite check. */
export const REWRITE_CHECK_NAME = "Common sentence pattern";

/** The check's plain name, raw: "Wording: Sign in" for a term, else its label. */
export function plainCheckName(dimension: string): string {
  if (dimension === TEMPLATE_REWRITE_CHECK) {
    return REWRITE_CHECK_NAME;
  }
  const label = plainDimensionLabel(dimension);
  return dimension.startsWith("term.") ? `Wording: ${label}` : label;
}

function safeCheckName(dimension: string): string {
  return toSafeText(plainCheckName(dimension));
}

/** A value as the writer reads it: a style name as is, the docs' own words in quotes. */
export function safeValueText(dimension: string, value: string): string {
  const label = plainValueLabel(dimension, value);
  const text = toSafeText(label.text);
  return label.quoted ? `"${text}"` : text;
}

export function checkIntroMessage(
  file: string,
  prodDocs: number,
  prodRef: string,
): string {
  return `Tulis checked ${safePath(file)} against ${formatPlural(prodDocs, "doc")} on ${safeRef(prodRef)}.`;
}

function foundPhrase(count: number): string {
  if (count === 0) {
    return "nothing that differs from your house style";
  }
  if (count === 1) {
    return "1 place that differs from your house style";
  }
  return `${formatCount(count)} places that differ from your house style`;
}

export function checkScopeMessage(
  linesChecked: LinesChecked,
  flagCount: number,
): string {
  const found = foundPhrase(flagCount);
  switch (linesChecked.kind) {
    case "changed":
      return `It looked only at the lines you changed, and found ${found}.`;
    case "new-file":
      return `This is a new page, so it looked at the whole page, and found ${found}.`;
    case "whole-page":
      return `It looked at the whole page, and found ${found}.`;
    case "whole-page-fallback":
      return `It couldn't tell which lines you changed, so it looked at the whole page, and found ${found}.`;
  }
}

export function checkFlagTitleMessage(
  position: number,
  line: number,
  dimension: string,
): string {
  return `${formatCount(position)}. Line ${formatCount(line)}: ${safeCheckName(dimension)}`;
}

export function checkYouWroteMessage(observation: Observation): string {
  return `   You wrote:    ${safeValueText(observation.dimension, observation.value)}`;
}

export function checkHouseStyleMessage(
  dimension: string,
  winner: string,
): string {
  return `   House style:  ${safeValueText(dimension, winner)}`;
}

/**
 * The "How sure:" line: Strong or Hint, and when editors have been changing
 * one wording to the house style, how many commits did it, and how often the
 * team dismissed this kind of flag. The words are shown like the "You wrote"
 * and "House style" lines show them; the dismissals are only a number.
 */
export function checkHowSureMessage(
  confidence: Confidence,
  dimension: string,
): string {
  const level = confidence.level === "strong" ? "Strong" : "Hint";
  const fix = confidence.historyFix;
  const dismissals = confidence.dismissals ?? 0;
  const sentences: string[] = [];
  if (fix !== undefined) {
    const from = safeValueText(dimension, fix.from);
    const to = safeValueText(dimension, fix.to);
    sentences.push(
      `Editors changed ${from} to ${to} in ${formatPlural(fix.commits, "commit")}.`,
    );
  }
  if (dismissals >= 1) {
    sentences.push(
      `Your team dismissed this ${formatPlural(dismissals, "time")}.`,
    );
  }
  if (sentences.length === 0) {
    return `   How sure:     ${level}`;
  }
  return `   How sure:     ${level}. ${sentences.join(" ")}`;
}

/** The writer's sentence in a rewrite block. */
export function checkRewriteYouWroteMessage(text: string): string {
  return `   You wrote:    ${toSafeText(text, EVIDENCE_OPTIONS)}`;
}

/** The suggested sentence in a rewrite block. */
export function checkRewriteSuggestionMessage(rewrite: string): string {
  return `   Suggestion:   ${toSafeText(rewrite, EVIDENCE_OPTIONS)}`;
}

/** Why a rewrite is suggested: how many docs write this kind of sentence. */
export function checkRewriteWhyMessage(docs: number): string {
  const verb = docs === 1 ? "writes" : "write";
  return `   Why:          ${formatCount(docs)} of your docs ${verb} this kind of sentence this way.`;
}

const WHY_CONTINUATION_INDENT = " ".repeat(17);

/**
 * The "Why:" line, plus a second line when the counts came from all docs. A
 * term the team chose needs no counts to explain it.
 */
export function checkWhyMessages(
  verdict: CheckVerdict,
  winner: string,
  pageDocType: string | undefined,
  prodBranch: string,
): string[] {
  if (verdict.teamChoice !== undefined) {
    return ["   Why:          Your team chose this term."];
  }
  const { decision, scope } = verdict;
  const winnerDocs =
    decision.values.find((entry) => entry.value === winner)?.docs ?? 0;
  const docs = formatCount(decision.docs);
  const used = formatCount(winnerDocs);
  const docWord = decision.docs === 1 ? "doc" : "docs";
  if (scope.kind === "doc-type") {
    return [
      `   Why:          Used in ${used} of the ${docs} "${toSafeText(scope.docType)}" ${docWord} where this comes up.`,
    ];
  }
  const lines = [
    `   Why:          Used in ${used} of the ${docs} ${docWord} where this comes up.`,
  ];
  if (pageDocType === undefined) {
    return lines;
  }
  const type = toSafeText(pageDocType);
  if (scope.reason === "doc-type-not-in-prod") {
    lines.push(
      `${WHY_CONTINUATION_INDENT}(There are no "${type}" docs on ${toSafeText(prodBranch, REF_OPTIONS)} yet, so Tulis used all your docs.)`,
    );
  } else if (scope.reason === "too-few-docs-in-doc-type") {
    lines.push(
      `${WHY_CONTINUATION_INDENT}(Too few "${type}" docs show this, so Tulis used all your docs.)`,
    );
  }
  return lines;
}

export const CHECK_EXAMPLES_HEADING = "   Examples from your docs:";

export function checkCheckNameMessage(dimension: string): string {
  return `   Check name: ${toSafeText(dimension)}`;
}

/** The text cut to 100 characters (97 and "..."), counted in code points. */
function cutEvidence(text: string): string {
  const characters = Array.from(text);
  if (characters.length <= MAX_EVIDENCE_CHARACTERS) {
    return text;
  }
  return `${characters.slice(0, MAX_EVIDENCE_CHARACTERS - 3).join("")}...`;
}

export function checkExampleMessage(line: EvidenceLine): string {
  return `     ${safePath(line.file)}, line ${formatCount(line.line)}: "${toSafeText(cutEvidence(line.text), EVIDENCE_OPTIONS)}"`;
}

export const NOT_JUDGED_HEADING = "Not judged, because your docs are split:";

/** "line 12", "lines 12 and 30", "lines 12, 30 and 41", then "and 3 more" past five. */
function linesPhrase(lines: readonly number[]): string {
  if (lines.length === 0) {
    return "";
  }
  const names = lines.map((line) => formatCount(line));
  if (names.length === 1) {
    return `, line ${names.join("")}`;
  }
  if (names.length <= MAX_NOT_JUDGED_LINES) {
    return `, lines ${joinNames(names)}`;
  }
  const more = names.length - MAX_NOT_JUDGED_LINES;
  return `, lines ${names.slice(0, MAX_NOT_JUDGED_LINES).join(", ")} and ${formatCount(more)} more`;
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

export function notJudgedMessage(check: UndecidedCheck): string {
  const { dimension, decision } = check.verdict;
  const head = `   ${safeCheckName(dimension)}${linesPhrase(observationLines(check.observations))}`;
  const [first, second] = decision.values;
  if (first === undefined) {
    return `${head}: Tulis found no clear style.`;
  }
  const firstPart = `${formatPlural(first.docs, "doc")} ${first.docs === 1 ? "uses" : "use"} ${safeValueText(dimension, first.value)}`;
  if (second === undefined) {
    return `${head}: ${firstPart}.`;
  }
  const secondPart = `${formatCount(second.docs)} ${second.docs === 1 ? "uses" : "use"} ${safeValueText(dimension, second.value)}`;
  const others = decision.values.length - 2 + decision.otherValues;
  const plus =
    others > 0 ? `, plus ${formatPlural(others, "other style")}` : "";
  return `${head}: ${firstPart}, ${secondPart}${plus}.`;
}

/** The lines for a page that was not checked: one, or two for an MDX error with a message. */
export function notCheckedMessages(
  file: string,
  reason: NotCheckedReason,
): string[] {
  const page = safePath(file);
  switch (reason.kind) {
    case "not-markdown":
      return [
        `Tulis only checks Markdown pages (.md and .mdx files), so it didn't check ${page}.`,
      ];
    case "not-in-docs-set":
      return [
        `${page} isn't part of your docs set, so Tulis didn't check it. The include and exclude settings in .tulis/config.yaml decide which files are part of it.`,
      ];
    case "too-large":
      return [
        `${page} is ${formatSize(reason.size)}, over the ${formatSize(reason.limit)} limit for one page, so Tulis didn't check it. You can raise the limit with maxFileSize in .tulis/config.yaml.`,
      ];
    case "skipped":
      break;
  }
  const { analysis } = reason;
  switch (analysis.reason) {
    case "non-english":
      return [
        `${page} doesn't look like it's written in English, so Tulis didn't check it.`,
      ];
    case "invalid-mdx": {
      const where =
        analysis.line === undefined
          ? ""
          : ` on line ${formatCount(analysis.line)}`;
      const lines = [
        `Tulis couldn't read ${page} because of an MDX error${where}, so it didn't check it.`,
      ];
      if (analysis.message !== undefined) {
        lines.push(`The MDX reader said: ${toSafeText(analysis.message)}`);
      }
      return lines;
    }
    case "too-deep":
      return [
        `${page} has Markdown nested too deeply to read safely, so Tulis didn't check it.`,
      ];
    case "preparation-error":
      return [`Tulis couldn't read ${page}, so it didn't check it.`];
    case "time-limit":
      return [`${page} took too long to read, so Tulis didn't check it.`];
  }
}

export function wholePageFallbackMessage(
  reason: WholeFileReason,
  prodBranch: string,
  file: string,
  baseGiven: boolean,
): string {
  const branch = toSafeText(prodBranch, REF_OPTIONS);
  const page = safePath(file);
  if (baseGiven) {
    switch (reason) {
      case "base-not-a-file":
        return `In the version Tulis compared with, ${page} wasn't a normal file, so Tulis checked the whole page.`;
      case "base-too-large":
        return `The version of ${page} Tulis compared with is over the size limit, so Tulis checked the whole page.`;
      case "base-missing-object":
        return `This clone doesn't have the version of ${page} to compare with, so Tulis checked the whole page. A partial clone may not have downloaded it.`;
      default:
        break;
    }
  }
  switch (reason) {
    case "no-head":
      return "Your branch has no commits yet, so Tulis checked the whole page.";
    case "no-merge-base":
      return `Tulis couldn't find where your branch split off from ${branch}, so it checked the whole page. This can happen in a shallow clone.`;
    case "base-not-a-file":
      return `Where your branch split off from ${branch}, ${page} wasn't a normal file, so Tulis checked the whole page.`;
    case "base-too-large":
      return `The version of ${page} where your branch split off from ${branch} is over the size limit, so Tulis checked the whole page.`;
    case "base-missing-object":
      return `This clone doesn't have the version of ${page} where your branch split off from ${branch}, so Tulis checked the whole page. A partial clone may not have downloaded it.`;
    case "too-many-changes":
      return `${page} changed in too many places to compare line by line, so Tulis checked the whole page.`;
  }
}

function ignoreCommentText(code: IgnoreWarning["code"]): string {
  switch (code) {
    case "unknown-form":
      return "Tulis doesn't recognise this ignore comment, so it has no effect. Use tulis-ignore, tulis-ignore-start or tulis-ignore-end.";
    case "bad-check-id":
      return "this ignore comment names a check in the wrong form, so it has no effect. Check names look like term.sign-in.";
    case "too-many-checks":
      return `this ignore comment names more than ${String(MAX_IGNORE_CHECKS)} checks, so it has no effect.`;
    case "end-with-checks":
      return "tulis-ignore-end can't name checks, so it has no effect.";
    case "too-long":
      return "this ignore comment is too long, so it has no effect.";
    case "inline-comment":
      return "an ignore comment needs a line of its own, so this one has no effect.";
    case "not-alone":
      return "an ignore comment needs a line of its own, with nothing else next to it, so this one has no effect.";
    case "nothing-to-ignore":
      return "this ignore comment has nothing after it to ignore.";
    case "unclosed-start":
      return "tulis-ignore-start has no tulis-ignore-end after it, so Tulis ignores the rest of the page.";
    case "stray-end":
      return "tulis-ignore-end has no tulis-ignore-start before it, so it has no effect.";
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
        "missing-object": " This clone doesn't have it.",
        "too-large": " It's over the size limit.",
        skipped: " Tulis skipped it when reading it.",
      }[warning.problem];
      return `Tulis couldn't read the ${branch} version of ${safePath(file)} again, so that version still counts toward your house style.${why}`;
    }
    case "evidence-docs-unavailable":
      return `Tulis couldn't read ${formatPlural(warning.count, "doc")} from its cache, so some examples may be missing. Running tulis index may fix this.`;
    case "ignore-comment":
      return `Line ${formatCount(warning.warning.line)}: ${ignoreCommentText(warning.warning.code)}`;
    case "more-ignore-comments":
      return `...and ${formatPlural(warning.count, "more problem")} with ignore comments on this page.`;
  }
}

/** The last line after several pages: how many were checked and what was found. */
export function checkSummaryMessage(
  checked: number,
  places: number,
  notChecked: number,
): string {
  const rest =
    notChecked === 0
      ? ""
      : ` ${formatPlural(notChecked, "page")} ${notChecked === 1 ? "wasn't" : "weren't"} checked.`;
  if (checked === 0) {
    return `Tulis checked no pages.${rest}`;
  }
  return `Tulis checked ${formatPlural(checked, "page")} and found ${foundPhrase(places)}.${rest}`;
}

/** A warning line about one page, when the run has several. */
export function pageLineMessage(file: string, line: string): string {
  return `${safePath(file)}: ${line}`;
}

/** Why the examples may not come from the newest docs. True for the whole run. */
export function evidenceHistoryMessage(
  status: "limited" | "unavailable",
  prodBranch: string,
): string {
  const branch = toSafeText(prodBranch, REF_OPTIONS);
  return status === "limited"
    ? `Tulis ran out of time reading the history of ${branch}, so some examples may not come from your newest docs.`
    : `Tulis couldn't read the history of ${branch}, so the examples are picked by folder, not by how recent they are.`;
}

export function shallowCloneMessage(): string {
  return "This is a shallow clone, so Tulis couldn't use past edits or tell which docs are newer. Fetch the full history for surer results (fetch-depth: 0 in GitHub Actions).";
}

/** Why the commit or branch given with --base can't be used. */
export function baseCommitErrorMessage(
  reason: BaseCommitProblem,
  typed: string,
): string {
  const name = toSafeText(typed, REF_OPTIONS);
  switch (reason) {
    case "bad-name":
      return `"${name}" isn't a commit or branch name Tulis accepts. Use a commit ID or a branch name, for example --base origin/main.`;
    case "not-found":
      return `Tulis can't find the commit or branch "${name}" in this clone. If the clone has only part of the history, fetch that commit first.`;
  }
}

export function checkFileErrorMessage(
  problem: CheckFileProblem,
  argument: string,
): string {
  const arg = safePath(argument);
  switch (problem) {
    case "missing":
      return `Tulis can't find ${arg}. Check the file name and try again.`;
    case "not-a-file":
      return `${arg} isn't a file. Give Tulis one Markdown page to check, for example docs/index.md.`;
    case "link":
      return `${arg} is a link, or is inside a linked folder. Tulis only checks real files, so give it the path of the file itself.`;
    case "outside-repo":
      return `${arg} is outside this git repo, so Tulis can't check it against your house style.`;
    case "bad-name":
      return `Tulis can't check ${arg}: its name has characters Tulis doesn't accept.`;
  }
}

// ---- tulis discover ----

/** A review file path as the user typed it, safe for a terminal. */
function safeFilePath(path: string): string {
  return toSafeText(path, REF_OPTIONS);
}

export function reviewFileProblemsMessage(path: string): string {
  return `The review file at ${safeFilePath(path)} has problems, so Tulis left it as it is:`;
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
  return `Tulis could not use the review file at ${safeFilePath(path)}: ${toSafeText(reason, REF_OPTIONS)}`;
}

export function sameRepoMessage(folder: string, earlier: string): string {
  return `${safeFilePath(folder)} is in the same repo as ${safeFilePath(earlier)}, so Tulis reads it once.`;
}

export function repoReadMessage(
  name: string,
  docs: number,
  skipped: number,
): string {
  const start = `${toSafeText(name, REF_OPTIONS)}: read ${formatCount(docs)} docs`;
  return skipped > 0
    ? `${start}, skipped ${formatCount(skipped)}.`
    : `${start}.`;
}

export function repoTruncatedMessage(name: string): string {
  return `${toSafeText(name, REF_OPTIONS)}: some words were not counted because the repo is very large.`;
}

export function discoverFoundMessage(groups: number, repos: number): string {
  const repoText = formatPlural(repos, "repo");
  return groups === 0
    ? `Found no words spelled more than one way in ${repoText}.`
    : `Found ${formatPlural(groups, "word group")} spelled more than one way in ${repoText}.`;
}

export function discoverSavedMessage(path: string, kept: number): string {
  const start = `Saved them to ${safeFilePath(path)}`;
  return kept > 0
    ? `${start}, keeping ${formatPlural(kept, "earlier decision")}.`
    : `${start}.`;
}

export function discoverNotFoundMessage(count: number): string {
  return count === 1
    ? "1 of those decisions is for a group this run didn't find. It stays at the end of the file."
    : `${formatCount(count)} of those decisions are for groups this run didn't find. They stay at the end of the file.`;
}

export function discoverNextMessage(): string {
  return "Next: open the file and write accept or reject for each group.";
}

export function discoverTookMessage(elapsedMs: number): string {
  return `Took ${formatSeconds(elapsedMs)}.`;
}

/** The line shown on a terminal while the history pass runs. */
export function historyStatusMessage(): string {
  return "Reading the history of edits";
}

/** One sentence on the word swaps found in the history. */
function swapsSentence(groupSwaps: number, otherPairs: number): string {
  const times = formatPlural(groupSwaps, "time");
  const others = formatPlural(otherPairs, "other word swap");
  if (groupSwaps > 0 && otherPairs > 0) {
    return `Editors swapped one word for another ${times} in your word groups, and ${others} showed up.`;
  }
  if (groupSwaps > 0) {
    return `Editors swapped one word for another ${times} in your word groups.`;
  }
  if (otherPairs > 0) {
    return `${formatPlural(otherPairs, "word swap")} showed up outside your word groups.`;
  }
  return "No word swaps showed up.";
}

/** The line after a finished history pass, printed on stdout. */
export function historyReadMessage(
  result: Extract<HistoryPassResult, { kind: "read" }>,
  elapsedMs: number,
): string {
  if (result.continued && result.commitsListed === 0) {
    return "The history is up to date.";
  }
  const commits = result.continued
    ? formatPlural(result.commitsListed, "new commit")
    : formatPlural(result.commitsListed, "commit");
  const limit = result.reachedLimit
    ? " (the newest; older ones aren't read)"
    : "";
  const swaps = swapsSentence(result.groupSwaps, result.otherPairs);
  return `Tulis read ${commits} of history${limit}. ${swaps} Took ${formatSeconds(elapsedMs)}.`;
}

/** The note when the history pass is skipped, printed on stderr. */
export function historySkippedMessage(reason: HistorySkipReason): string {
  return reason === "shallow-clone"
    ? "Tulis skipped the history of edits: this is a shallow clone, so past edits aren't in it. Run git fetch --unshallow to include them."
    : "Tulis skipped the history of edits: this is a partial clone, and reading old versions of docs would download them.";
}

/** The reason in a failure warning: the error's message as one safe line, without a final full stop. */
function failureReason(error: unknown): string {
  const fallback = "something unexpected went wrong";
  const raw = error instanceof Error ? error.message : fallback;
  const safe = toSafeText(raw, REF_OPTIONS);
  const trimmed = safe.endsWith(".") ? safe.slice(0, -1) : safe;
  return trimmed.trim() === "" ? fallback : trimmed;
}

/** The warning when the history pass fails, printed on stderr. */
export function historyFailedMessage(error: unknown): string {
  return `Tulis couldn't read the history of edits (${failureReason(error)}). The index is saved and nothing else is affected.`;
}

/** The warning when the suggested word groups can't be saved, printed on stderr. */
export function pendingFailedMessage(error: unknown): string {
  return `Tulis couldn't save the suggested word groups (${failureReason(error)}). The index is saved and nothing else is affected.`;
}
