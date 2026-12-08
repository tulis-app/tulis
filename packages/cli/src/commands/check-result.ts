/**
 * What `tulis check` found for one page, as plain data. The check command
 * builds it; the text and JSON renderers turn it into output. Every string
 * that came from the repo (paths, values, doc types, evidence text) is raw
 * here: only the renderers make it safe for where it goes.
 */
import type {
  CheckFlag,
  EvidenceLine,
  IgnoreWarning,
  PageRange,
  ProdCopyProblem,
  SkippedAnalysis,
  TemplateRewrite,
  UndecidedCheck,
  WholeFileReason,
} from "@tulis/pena";

/** JSON format version for `tulis check`; removing or changing a field bumps it. */
export const CHECK_SCHEMA_VERSION = 1;

/** The `--scope` flag. */
export type CheckScopeOption = "changed" | "file";

/** The `--format` flag. */
export type CheckFormat = "text" | "json";

/** Which lines of the page were looked at. */
export type LinesChecked =
  /** Only the lines the writer changed since the merge base. */
  | { readonly kind: "changed" }
  /** The page is new on this branch, so every line. */
  | { readonly kind: "new-file" }
  /** The writer asked for the whole page (`--scope file`). */
  | { readonly kind: "whole-page" }
  /** The changed lines could not be found, so every line; the reason becomes a warning. */
  | { readonly kind: "whole-page-fallback"; readonly reason: WholeFileReason };

/** One flag, placed in the page, with its evidence. */
export type ReportedFlag =
  /** A Layer 1 check: the writer's value differs from the house style. */
  | {
      readonly kind: "check";
      readonly flag: CheckFlag;
      readonly range: PageRange;
      /** Up to MAX_CHECK_EVIDENCE lines; empty when none could be read. */
      readonly evidence: readonly EvidenceLine[];
    }
  /** A sentence that nearly follows a common sentence pattern. */
  | {
      readonly kind: "rewrite";
      readonly rewrite: TemplateRewrite;
      readonly range: PageRange;
      /** Example sentences from prod docs; empty when none could be read. */
      readonly evidence: readonly EvidenceLine[];
    };

/**
 * Page order: by where the flag starts. On a tie the Layer 1 flag comes
 * first, so a word-choice flag at the start of a sentence is read before the
 * rewrite of that sentence. Returns a new list; the sort is stable.
 */
export function orderReportedFlags(
  flags: readonly ReportedFlag[],
): ReportedFlag[] {
  const rank = (flag: ReportedFlag): number => (flag.kind === "check" ? 0 : 1);
  return [...flags].sort(
    (a, b) =>
      a.range.start.line - b.range.start.line ||
      a.range.start.column - b.range.start.column ||
      rank(a) - rank(b),
  );
}

/** A problem worth telling the writer about; never changes the exit code. */
export type CheckWarning =
  /** The page's prod copy is counted but could not be read again, so it still counts. */
  | {
      readonly kind: "prod-copy-unavailable";
      readonly problem: ProdCopyProblem;
    }
  /** The history read stopped early or failed, so evidence order fell back to folders. */
  | {
      readonly kind: "evidence-history";
      readonly status: "limited" | "unavailable";
    }
  /** Evidence docs whose cache entry was missing or damaged. */
  | { readonly kind: "evidence-docs-unavailable"; readonly count: number }
  /** A problem with an ignore comment on the page. */
  | { readonly kind: "ignore-comment"; readonly warning: IgnoreWarning }
  /** Ignore comment problems left out after the first ones. */
  | { readonly kind: "more-ignore-comments"; readonly count: number };

/** Why the page was not checked. None of these is an error: the exit code stays 0. */
export type NotCheckedReason =
  /** Not a .md or .mdx file. */
  | { readonly kind: "not-markdown" }
  /** A Markdown file that the include and exclude settings leave out. */
  | { readonly kind: "not-in-docs-set" }
  /** Larger than maxFileSize. */
  | {
      readonly kind: "too-large";
      readonly size: number;
      readonly limit: number;
    }
  /** Analysing the page skipped it (not English, MDX error, nested too deeply...). */
  | { readonly kind: "skipped"; readonly analysis: SkippedAnalysis };

/** What one `tulis check` run produced. */
export interface CheckRun {
  /** The page, repo-relative with forward slashes. */
  readonly file: string;
  readonly scopeOption: CheckScopeOption;
  /** The prod branch as asked for and the ref used, for example "main" and "refs/remotes/origin/main". */
  readonly prodBranch: string;
  readonly prodRef: string;
  /** Full prod commit ID. */
  readonly prodCommit: string;
  /** Analysed docs on prod the house style was learned from. */
  readonly prodDocs: number;
  /**
   * Already-worded lines from the team files (config, variants, writer
   * decisions), in the order to show them. Already safe for a terminal.
   */
  readonly notes: readonly string[];
  readonly warnings: readonly CheckWarning[];
  readonly result: CheckResult;
}

export type CheckResult =
  | {
      readonly kind: "checked";
      readonly linesChecked: LinesChecked;
      /** The page's doc type name; undefined when it has none. */
      readonly docType: string | undefined;
      /** In page order. */
      readonly flags: readonly ReportedFlag[];
      /** Checks the page uses where prod is split, sorted by dimension. */
      readonly noClearConvention: readonly UndecidedCheck[];
    }
  | { readonly kind: "not-checked"; readonly reason: NotCheckedReason };

/** Why the page argument could not be used. Each is exit code 2. */
export type CheckFileProblem =
  "missing" | "not-a-file" | "link" | "outside-repo" | "bad-name";

/** The page the writer named can't be checked at all (exit code 2). */
export class CheckFileError extends Error {
  readonly problem: CheckFileProblem;
  /** The argument as the writer typed it, raw. */
  readonly argument: string;

  constructor(problem: CheckFileProblem, argument: string) {
    super("The page to check cannot be used.");
    this.name = "CheckFileError";
    this.problem = problem;
    this.argument = argument;
  }
}
