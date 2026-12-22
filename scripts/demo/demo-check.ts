/**
 * The demo's self-check: does one `tulis check --format json`
 * result still have what the demo needs? A pure function over parsed JSON.
 * The input is untrusted, so a wrong shape is reported as a problem and never
 * throws.
 */

export interface DemoCheckResult {
  readonly passed: boolean;
  /** Number of flags found (0 when the shape is wrong). */
  readonly flags: number;
  /** Number of `template.rewrite` flags. */
  readonly rewrites: number;
  readonly problems: string[];
}

const REWRITE_CHECK_ID = "template.rewrite";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function hasCounts(flag: Record<string, unknown>): boolean {
  const counts = flag["counts"];
  return isRecord(counts) && Object.keys(counts).length > 0;
}

function hasEvidence(flag: Record<string, unknown>): boolean {
  const evidence = flag["evidence"];
  return Array.isArray(evidence) && evidence.length > 0;
}

function hasSuggestion(flag: Record<string, unknown>): boolean {
  const suggestion = flag["suggestion"];
  return typeof suggestion === "string" && suggestion.trim() !== "";
}

function isGoodRewrite(flag: Record<string, unknown>): boolean {
  return (
    flag["checkId"] === REWRITE_CHECK_ID &&
    hasSuggestion(flag) &&
    hasEvidence(flag)
  );
}

/** The entry for the one page the demo checks. */
function demoPage(json: unknown): unknown {
  if (!isRecord(json) || !Array.isArray(json["pages"])) {
    return undefined;
  }
  const pages: unknown[] = json["pages"];
  return pages[0];
}

export function checkDemo(json: unknown): DemoCheckResult {
  const page = demoPage(json);
  if (!isRecord(page) || !Array.isArray(page["flags"])) {
    return {
      passed: false,
      flags: 0,
      rewrites: 0,
      problems: ["The result has no list of flags."],
    };
  }
  const entries: unknown[] = page["flags"];
  const flags = entries.filter(isRecord);
  const problems: string[] = [];

  if (entries.length === 0) {
    problems.push("No place was flagged on the demo page.");
  }
  if (flags.length !== entries.length) {
    problems.push("Some flags are not in the expected shape.");
  }
  if (flags.some((flag) => !hasCounts(flag))) {
    problems.push("A flag has no counts from the docs.");
  }
  if (flags.some((flag) => !hasEvidence(flag))) {
    problems.push("A flag has no example lines from the docs.");
  }
  const rewrites = flags.filter((flag) => flag["checkId"] === REWRITE_CHECK_ID);
  if (!rewrites.some(isGoodRewrite)) {
    problems.push(
      "No rewrite suggestion has both suggested text and example lines.",
    );
  }

  return {
    passed: problems.length === 0,
    flags: entries.length,
    rewrites: rewrites.length,
    problems,
  };
}
