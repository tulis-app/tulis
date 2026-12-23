/**
 * The two outputs of `tulis check`: text for writers and JSON for
 * scripts. All wording lives in `messages.ts`; this file lays it out.
 */
import {
  TEMPLATE_REWRITE_CHECK,
  plainValueLabel,
  toSafeText,
  type Confidence,
  type FixItem,
  type PageRange,
  type UndecidedCheck,
} from "@tulis/pena";
import type {
  CheckReport,
  CheckRun,
  LinesChecked,
  NotCheckedReason,
  PageResult,
  ReportedFlag,
} from "./check-result.js";
import { CHECK_SCHEMA_VERSION, flagLevel } from "./check-result.js";
import { shortRef } from "../format.js";
import {
  columnLines,
  labelledLines,
  type Cell,
  type Column,
} from "../layout.js";
import {
  ALL_DOC_TYPES_NOTE,
  CHECK_LABELS,
  NOT_JUDGED_HEADING,
  TEAM_CHOICE_NOTE,
  checkCountsMessage,
  checkDismissedMessage,
  checkDocsMessage,
  checkEditorsMessage,
  checkExampleMessage,
  checkLevelMessage,
  checkLineMessage,
  checkScopeMessage,
  checkSentenceText,
  checkSummaryMessage,
  checkUsedInMessage,
  checkWarningMessage,
  notCheckedMessage,
  notJudgedCountsMessage,
  notJudgedLinesMessage,
  observationLines,
  pageLineMessage,
  plainCheckName,
  safePath,
  safeValueText,
  usesAllDocTypes,
  wholePageFallbackMessage,
} from "../messages.js";
import { PLAIN_STYLE, type Style } from "../style.js";

/** Wide enough for "Line 999", so most pages line up the same way. */
const LINE_COLUMN_WIDTH = 8;
const LABEL_WIDTH = 11;
const LEFT: Column = { align: "left" };

/**
 * Template counts always come from the whole repo, never one doc type, so
 * there is no fallback reason to give (unlike the counts of a single check).
 */
const REPO_COUNTS_FROM = { kind: "repo" };

/** The check a flag belongs to. */
export function checkIdOf(reported: ReportedFlag): string {
  return reported.kind === "rewrite"
    ? TEMPLATE_REWRITE_CHECK
    : reported.flag.observation.dimension;
}

/** One line per flag, in columns: where, which check, how sure, its ID. */
function flagTitleLines(
  flags: readonly ReportedFlag[],
  style: Style,
): string[] {
  const rows = flags.map((reported): Cell[] => {
    const id = checkIdOf(reported);
    const level = flagLevel(reported);
    const line = checkLineMessage(reported.range.start.line);
    return [
      { text: line.padEnd(LINE_COLUMN_WIDTH) },
      { text: toSafeText(plainCheckName(id)), paint: style.bold },
      level === "strong"
        ? { text: checkLevelMessage(level), paint: style.bold }
        : { text: checkLevelMessage(level) },
      { text: toSafeText(id), paint: style.dim },
    ];
  });
  return columnLines(rows, [LEFT, LEFT, LEFT, LEFT]);
}

/** Two pieces of text in one cell, each painted on its own. */
function twoPartCell(first: Cell, second: Cell): Cell {
  const paint = (part: Cell, text: string): string =>
    part.paint === undefined ? text : part.paint(text);
  return {
    text: first.text + second.text,
    paint: (whole) =>
      paint(first, whole.slice(0, first.text.length)) +
      paint(second, whole.slice(first.text.length)),
  };
}

/** What the page says, what it could say, and how many docs say so. */
function comparisonValues(
  reported: ReportedFlag,
  docType: string | undefined,
  style: Style,
): {
  readonly youWrote: Cell;
  readonly target: { readonly label: string; readonly value: Cell };
  readonly usedIn: Cell | undefined;
} {
  if (reported.kind === "rewrite") {
    const { rewrite } = reported;
    return {
      youWrote: { text: checkSentenceText(rewrite.text) },
      target: {
        label: CHECK_LABELS.suggestion,
        value: {
          text: checkSentenceText(rewrite.rewrite),
          paint: style.accent,
        },
      },
      // Sentence patterns are always counted across the whole repo.
      usedIn: { text: checkDocsMessage(rewrite.match.docs) },
    };
  }
  const { observation, winner, verdict } = reported.flag;
  const { dimension } = observation;
  const youWrote = { text: safeValueText(dimension, observation.value) };
  const houseStyle = {
    text: safeValueText(dimension, winner),
    paint: style.accent,
  };
  const label = CHECK_LABELS.houseStyle;
  if (verdict.teamChoice !== undefined) {
    const value = twoPartCell(houseStyle, {
      text: `, ${TEAM_CHOICE_NOTE}`,
    });
    return { youWrote, target: { label, value }, usedIn: undefined };
  }
  const counts = { text: checkUsedInMessage(verdict, winner) };
  return {
    youWrote,
    target: { label, value: houseStyle },
    usedIn: usesAllDocTypes(verdict, docType)
      ? twoPartCell(counts, {
          text: ` ${ALL_DOC_TYPES_NOTE}`,
          paint: style.dim,
        })
      : counts,
  };
}

/** The label and value lines under a flag's first line. */
function flagDetailLines(
  reported: ReportedFlag,
  docType: string | undefined,
  style: Style,
): string[] {
  const { youWrote, target, usedIn } = comparisonValues(
    reported,
    docType,
    style,
  );
  const { historyFix, dismissals = 0 } =
    reported.kind === "rewrite"
      ? reported.rewrite.confidence
      : reported.flag.confidence;
  const row = (label: string, values: readonly Cell[]) => ({
    label: { text: label, paint: style.dim },
    values,
  });
  return labelledLines(
    [
      row(CHECK_LABELS.youWrote, [youWrote]),
      row(target.label, [target.value]),
      row(CHECK_LABELS.usedIn, usedIn === undefined ? [] : [usedIn]),
      row(
        CHECK_LABELS.editors,
        historyFix === undefined
          ? []
          : [{ text: checkEditorsMessage(historyFix, checkIdOf(reported)) }],
      ),
      row(
        CHECK_LABELS.dismissed,
        dismissals >= 1 ? [{ text: checkDismissedMessage(dismissals) }] : [],
      ),
      row(
        CHECK_LABELS.examples,
        reported.evidence.map((line) => ({
          text: checkExampleMessage(line),
          paint: style.dim,
        })),
      ),
    ],
    { indent: 4, labelWidth: LABEL_WIDTH },
  );
}

function notJudgedLines(checks: readonly UndecidedCheck[]): string[] {
  const rows = checks.map((check): Cell[] => [
    { text: notJudgedLinesMessage(observationLines(check.observations)) },
    { text: toSafeText(plainCheckName(check.verdict.dimension)) },
    { text: notJudgedCountsMessage(check) },
  ]);
  return columnLines(rows, [LEFT, LEFT, LEFT]);
}

/** How many flags of each level. */
function countLevels(flags: readonly ReportedFlag[]): {
  readonly strong: number;
  readonly hints: number;
} {
  const strong = flags.filter((flag) => flagLevel(flag) === "strong").length;
  return { strong, hints: flags.length - strong };
}

/** stdout for --format text for one page, ending with one line break. */
export function renderCheckText(
  run: CheckRun,
  style: Style = PLAIN_STYLE,
): string {
  const { result } = run;
  const path = style.bold(safePath(run.file));
  if (result.kind === "not-checked") {
    return `${path}\n${notCheckedMessage(result.reason)}\n`;
  }
  const { strong, hints } = countLevels(result.flags);
  const lines = [
    path,
    `${checkCountsMessage(strong, hints)} ${checkScopeMessage(result.linesChecked)}`,
  ];
  const titles = flagTitleLines(result.flags, style);
  result.flags.forEach((reported, index) => {
    lines.push(
      "",
      titles[index] ?? "",
      ...flagDetailLines(reported, result.docType, style),
    );
  });
  if (result.noClearConvention.length > 0) {
    lines.push(
      "",
      NOT_JUDGED_HEADING,
      "",
      ...notJudgedLines(result.noClearConvention),
    );
  }
  return `${lines.join("\n")}\n`;
}

/** The numbers of the summary line. */
export function countReport(report: CheckReport): {
  readonly checked: number;
  readonly notChecked: number;
  readonly strong: number;
  readonly hints: number;
} {
  const checked = report.pages.flatMap(({ result }) =>
    result.kind === "checked" ? [result] : [],
  );
  return {
    checked: checked.length,
    notChecked: report.pages.length - checked.length,
    ...countLevels(checked.flatMap((result) => result.flags)),
  };
}

/**
 * stdout for --format text for a whole run. One page reads as it does on its
 * own; several pages end with a line counting them all.
 */
export function renderCheckReportText(
  report: CheckReport,
  style: Style = PLAIN_STYLE,
): string {
  const blocks = report.pages.map((page) =>
    renderCheckText({ ...report.run, ...page }, style),
  );
  if (blocks.length === 1) {
    return blocks.join("");
  }
  const summary = checkSummaryMessage(countReport(report));
  return [...blocks, `${summary}\n`].join("\n");
}

/** The warning lines about one page: the whole-page fallback, then each warning. */
function pageWarningLines(run: CheckRun): string[] {
  const lines: string[] = [];
  const { result } = run;
  if (
    result.kind === "checked" &&
    result.linesChecked.kind === "whole-page-fallback"
  ) {
    lines.push(
      wholePageFallbackMessage(
        result.linesChecked.reason,
        run.prodBranch,
        run.file,
        run.baseCommit !== undefined,
      ),
    );
  }
  for (const warning of run.warnings) {
    lines.push(checkWarningMessage(warning, run.prodBranch, run.file));
  }
  return lines;
}

/** The lines about the run, then those about the page. */
export function checkWarningLines(run: CheckRun): string[] {
  return [...run.notes, ...pageWarningLines(run)];
}

/**
 * The warning lines for a whole run: the run's lines once, then each page's.
 * With several pages, each page's lines start with its path.
 */
export function checkReportWarningLines(report: CheckReport): string[] {
  const several = report.pages.length > 1;
  return [
    ...report.run.notes,
    ...report.pages.flatMap((page) => {
      const lines = pageWarningLines({ ...report.run, ...page });
      return several
        ? lines.map((line) => pageLineMessage(page.file, line))
        : lines;
    }),
  ];
}

/** Docs per listed value; a null-prototype-safe build so "__proto__" is a plain key. */
function countsOf(
  values: readonly { readonly value: string; readonly docs: number }[],
): Record<string, number> {
  return Object.fromEntries(values.map((entry) => [entry.value, entry.docs]));
}

export function jsonRange(range: PageRange) {
  return {
    start: { line: range.start.line, col: range.start.column },
    end: { line: range.end.line, col: range.end.column },
  };
}

/** The score to 2 decimals, the level and the team's dismissals; hidden flags are never reported, so the level is strong or hint. */
function jsonConfidence(confidence: Confidence) {
  return {
    confidence: Math.round(confidence.score * 100) / 100,
    level: confidence.level === "strong" ? "strong" : "hint",
    dismissals: confidence.dismissals ?? 0,
  };
}

/** What the JSON output needs beyond the report itself. */
export interface CheckJsonExtras {
  readonly tulisVersion: string;
  readonly elapsedMs: number;
  /** Analysed prod docs, which the counts come from. */
  readonly docsCompared: number;
  /**
   * The flags and rewrites that `tulis fix` can fix, on the lines checked.
   * With `--base` those can be other lines than `tulis fix` looks at, because
   * it always compares with prod.
   */
  readonly fixable: ReadonlySet<FixItem["subject"]>;
}

/** The fields about one flag that come last, after the ones first shipped. */
function jsonFlagTexts(
  texts: { readonly found: string; readonly expected: string },
  subject: FixItem["subject"],
  fixable: CheckJsonExtras["fixable"],
) {
  const { historyFix } = subject.confidence;
  return {
    foundText: texts.found,
    expectedText: texts.expected,
    fixable: fixable.has(subject),
    historyFix:
      historyFix === undefined
        ? null
        : {
            from: historyFix.from,
            to: historyFix.to,
            commits: historyFix.commits,
          },
  };
}

/** One entry of `flags` in the JSON output, for either kind of flag. */
function jsonFlag(
  file: string,
  reported: ReportedFlag,
  fixable: CheckJsonExtras["fixable"],
) {
  const evidence = reported.evidence.map((line) => ({
    file: line.file,
    line: line.line,
    text: line.text,
  }));
  if (reported.kind === "rewrite") {
    const { rewrite } = reported;
    return {
      file,
      range: jsonRange(reported.range),
      checkId: TEMPLATE_REWRITE_CHECK,
      name: plainCheckName(TEMPLATE_REWRITE_CHECK),
      found: rewrite.text,
      expected: rewrite.rewrite,
      teamChoice: null,
      ...jsonConfidence(rewrite.confidence),
      suggestion: rewrite.rewrite,
      counts: countsOf([
        { value: rewrite.match.text, docs: rewrite.match.docs },
      ]),
      countsFrom: REPO_COUNTS_FROM,
      evidence,
      ...jsonFlagTexts(
        { found: rewrite.text, expected: rewrite.rewrite },
        rewrite,
        fixable,
      ),
    };
  }
  const { observation, winner, verdict } = reported.flag;
  return {
    file,
    range: jsonRange(reported.range),
    checkId: observation.dimension,
    name: plainCheckName(observation.dimension),
    found: observation.value,
    expected: winner,
    teamChoice: verdict.teamChoice ?? null,
    ...jsonConfidence(reported.flag.confidence),
    suggestion: reported.flag.suggestion,
    counts: countsOf(verdict.decision.values),
    countsFrom: verdict.scope,
    evidence,
    ...jsonFlagTexts(
      {
        found: plainValueLabel(observation.dimension, observation.value).text,
        expected: plainValueLabel(observation.dimension, winner).text,
      },
      reported.flag,
      fixable,
    ),
  };
}

/** Why a page was not checked, as `check` and `fix` give it in JSON. */
export function jsonNotChecked(reason: NotCheckedReason) {
  return { reason: reason.kind, message: notCheckedMessage(reason) };
}

/** Which lines were looked at, in the JSON words for it. */
export function jsonLinesChecked(linesChecked: LinesChecked) {
  return linesChecked.kind === "whole-page-fallback"
    ? { linesChecked: "whole-page", wholePageReason: linesChecked.reason }
    : { linesChecked: linesChecked.kind, wholePageReason: undefined };
}

/** The flag counts of one page or of several. */
function jsonTotals(
  flags: readonly ReportedFlag[],
  fixable: CheckJsonExtras["fixable"],
) {
  const { strong, hints } = countLevels(flags);
  return {
    flags: flags.length,
    strong,
    hint: hints,
    fixable: flags.filter((reported) =>
      fixable.has(reported.kind === "check" ? reported.flag : reported.rewrite),
    ).length,
  };
}

/** One entry of `pages` in the JSON output. */
function jsonPage(
  run: CheckRun,
  page: PageResult,
  fixable: CheckJsonExtras["fixable"],
) {
  const { result } = page;
  const checked = result.kind === "checked" ? result : undefined;
  const notChecked = result.kind === "not-checked" ? result : undefined;
  const lines =
    checked === undefined ? undefined : jsonLinesChecked(checked.linesChecked);
  return {
    file: page.file,
    checked: checked !== undefined,
    linesChecked: lines?.linesChecked,
    wholePageReason: lines?.wholePageReason,
    notChecked:
      notChecked === undefined ? undefined : jsonNotChecked(notChecked.reason),
    warnings: pageWarningLines(run),
    flags: (checked?.flags ?? []).map((reported) =>
      jsonFlag(page.file, reported, fixable),
    ),
    noClearConvention: (checked?.noClearConvention ?? []).map((check) => ({
      checkId: check.verdict.dimension,
      name: plainCheckName(check.verdict.dimension),
      lines: observationLines(check.observations),
      counts: countsOf(check.verdict.decision.values),
      values: check.verdict.decision.values.map((entry) => ({
        value: entry.value,
        text: plainValueLabel(check.verdict.dimension, entry.value).text,
        docs: entry.docs,
      })),
    })),
    docType: checked?.docType ?? null,
    totals: jsonTotals(checked?.flags ?? [], fixable),
  };
}

/** stdout for --format json: two-space indent and one line break. */
export function renderCheckJson(
  report: CheckReport,
  extras: CheckJsonExtras,
): string {
  const { run } = report;
  const output = {
    schemaVersion: CHECK_SCHEMA_VERSION,
    tulisVersion: extras.tulisVersion,
    prodRef: shortRef(run.prodRef),
    prodCommit: run.prodCommit,
    base: run.baseCommit ?? null,
    scope: run.scopeOption,
    failOn: report.failOn,
    failed: report.failed,
    warnings: run.notes,
    pages: report.pages.map((page) =>
      jsonPage({ ...run, ...page }, page, extras.fixable),
    ),
    command: "check",
    elapsedMs: extras.elapsedMs,
    prodBranch: run.prodBranch,
    docsCompared: extras.docsCompared,
    totals: {
      pages: report.pages.length,
      pagesChecked: countReport(report).checked,
      ...jsonTotals(
        report.pages.flatMap(({ result }) =>
          result.kind === "checked" ? result.flags : [],
        ),
        extras.fixable,
      ),
    },
  };
  return `${JSON.stringify(output, null, 2)}\n`;
}
