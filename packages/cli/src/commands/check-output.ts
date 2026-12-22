/**
 * The two outputs of `tulis check`: plain text for writers and JSON for
 * scripts. All wording lives in `messages.ts`; this file lays it out.
 */
import type { Confidence, PageRange } from "@tulis/pena";
import type { CheckRun, ReportedFlag } from "./check-result.js";
import { CHECK_SCHEMA_VERSION } from "./check-result.js";
import { TEMPLATE_REWRITE_CHECK } from "@tulis/pena";
import { shortRef } from "../format.js";
import {
  CHECK_EXAMPLES_HEADING,
  NOT_JUDGED_HEADING,
  checkCheckNameMessage,
  checkExampleMessage,
  checkFlagTitleMessage,
  checkHowSureMessage,
  checkHouseStyleMessage,
  checkIntroMessage,
  checkRewriteSuggestionMessage,
  checkRewriteWhyMessage,
  checkRewriteYouWroteMessage,
  checkScopeMessage,
  checkWarningMessage,
  checkWhyMessages,
  checkYouWroteMessage,
  notCheckedMessages,
  notJudgedMessage,
  observationLines,
  plainCheckName,
  wholePageFallbackMessage,
} from "../messages.js";

const SEPARATOR = "-".repeat(60);

/**
 * Template counts always come from the whole repo, never one doc type, so
 * there is no fallback reason to give (unlike the Layer 1 `countsFrom`).
 */
const REPO_COUNTS_FROM = { kind: "repo" };

/** The "Examples from your docs" block, or nothing when there are none. */
function exampleLines(evidence: ReportedFlag["evidence"]): string[] {
  if (evidence.length === 0) {
    return [];
  }
  return [CHECK_EXAMPLES_HEADING, ...evidence.map(checkExampleMessage)];
}

function flagBlock(
  reported: ReportedFlag,
  position: number,
  docType: string | undefined,
  prodBranch: string,
): string[] {
  const line = reported.range.start.line;
  if (reported.kind === "rewrite") {
    const { rewrite } = reported;
    return [
      checkFlagTitleMessage(position, line, TEMPLATE_REWRITE_CHECK),
      checkRewriteYouWroteMessage(rewrite.text),
      checkRewriteSuggestionMessage(rewrite.rewrite),
      checkHowSureMessage(rewrite.confidence, TEMPLATE_REWRITE_CHECK),
      checkRewriteWhyMessage(rewrite.match.docs),
      ...exampleLines(reported.evidence),
      checkCheckNameMessage(TEMPLATE_REWRITE_CHECK),
    ];
  }
  const { observation, winner, verdict } = reported.flag;
  return [
    checkFlagTitleMessage(position, line, observation.dimension),
    checkYouWroteMessage(observation),
    checkHouseStyleMessage(observation.dimension, winner),
    checkHowSureMessage(reported.flag.confidence, observation.dimension),
    ...checkWhyMessages(verdict, winner, docType, prodBranch),
    ...exampleLines(reported.evidence),
    checkCheckNameMessage(observation.dimension),
  ];
}

/** stdout for --format text, ending with one line break. */
export function renderCheckText(run: CheckRun): string {
  const { result } = run;
  if (result.kind === "not-checked") {
    return `${notCheckedMessages(run.file, result.reason).join("\n")}\n`;
  }
  const lines = [
    checkIntroMessage(run.file, run.prodDocs, run.prodRef),
    checkScopeMessage(result.linesChecked, result.flags.length),
  ];
  if (result.flags.length > 0) {
    lines.push("", SEPARATOR);
    result.flags.forEach((flag, index) => {
      if (index > 0) {
        lines.push("");
      }
      lines.push(...flagBlock(flag, index + 1, result.docType, run.prodBranch));
    });
    lines.push(SEPARATOR);
  }
  if (result.noClearConvention.length > 0) {
    lines.push("", NOT_JUDGED_HEADING);
    for (const check of result.noClearConvention) {
      lines.push(notJudgedMessage(check));
    }
  }
  return `${lines.join("\n")}\n`;
}

/** The warning lines: notes, the whole-page fallback, then each warning. */
export function checkWarningLines(run: CheckRun): string[] {
  const lines = [...run.notes];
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
      ),
    );
  }
  for (const warning of run.warnings) {
    lines.push(checkWarningMessage(warning, run.prodBranch, run.file));
  }
  return lines;
}

/** Docs per listed value; a null-prototype-safe build so "__proto__" is a plain key. */
function countsOf(
  values: readonly { readonly value: string; readonly docs: number }[],
): Record<string, number> {
  return Object.fromEntries(values.map((entry) => [entry.value, entry.docs]));
}

function jsonRange(range: PageRange) {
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

/** One entry of `flags` in the JSON output, for either kind of flag. */
function jsonFlag(file: string, reported: ReportedFlag) {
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
  };
}

/** stdout for --format json: two-space indent and one line break. */
export function renderCheckJson(
  run: CheckRun,
  options: { readonly tulisVersion: string },
): string {
  const { result } = run;
  const checked = result.kind === "checked" ? result : undefined;
  const notChecked = result.kind === "not-checked" ? result : undefined;
  const output = {
    schemaVersion: CHECK_SCHEMA_VERSION,
    tulisVersion: options.tulisVersion,
    prodRef: shortRef(run.prodRef),
    prodCommit: run.prodCommit,
    file: run.file,
    scope: run.scopeOption,
    checked: checked !== undefined,
    linesChecked:
      checked === undefined
        ? undefined
        : checked.linesChecked.kind === "whole-page-fallback"
          ? "whole-page"
          : checked.linesChecked.kind,
    notChecked:
      notChecked === undefined
        ? undefined
        : {
            reason: notChecked.reason.kind,
            message: notCheckedMessages(run.file, notChecked.reason).join(" "),
          },
    warnings: checkWarningLines(run),
    flags: (checked?.flags ?? []).map((reported) =>
      jsonFlag(run.file, reported),
    ),
    noClearConvention: (checked?.noClearConvention ?? []).map((check) => ({
      checkId: check.verdict.dimension,
      name: plainCheckName(check.verdict.dimension),
      lines: observationLines(check.observations),
      counts: countsOf(check.verdict.decision.values),
    })),
  };
  return `${JSON.stringify(output, null, 2)}\n`;
}
