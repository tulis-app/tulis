/**
 * Shared shapes for the precision set (`pnpm precision:sample` and
 * `pnpm precision:score`).
 *
 * The sample maker checks every doc page of a pinned corpus, collects every
 * flag Tulis raises, and picks a fixed number at random (the same ones every
 * run). A person labels each picked flag right, wrong or unsure in a label
 * file. The scorer then works out precision: right / (right + wrong).
 *
 * Unlike the snapshots, the label file holds real text from the corpora (the
 * flagged line and examples), because a person must read it to judge the
 * flag. So it is always written outside the Tulis repo.
 */

/** Bumped when the label file layout changes, so old files are rejected. */
export const LABEL_FILE_VERSION = 1;

/** Flags picked per corpus. */
export const FLAGS_PER_CORPUS = 100;

/** Largest label file read, in UTF-8 bytes. */
export const MAX_LABEL_FILE_BYTES = 8 * 1024 * 1024;

/** Longest flagged-line text kept, in characters; longer text is cut. */
export const MAX_LINE_TEXT_CHARS = 400;

/** Examples kept per flag, taken from the flag's evidence in order. */
export const EXAMPLES_PER_FLAG = 2;

/**
 * right: a writer on that team would want to be shown this.
 * wrong: noise (the house style claim is wrong, the place is a fair
 * exception, or the flag points at the wrong thing).
 * unsure: the labeller can't tell; it counts as neither.
 */
export type Label = "right" | "wrong" | "unsure";

export const LABELS: readonly Label[] = ["right", "wrong", "unsure"];

/** How sure Tulis was when it raised a flag: shown as strong, or as a hint. */
export type SampleLevel = "strong" | "hint";

export const SAMPLE_LEVELS: readonly SampleLevel[] = ["strong", "hint"];

/** One example from the flag's evidence: another doc's matching line. */
export interface SampleExample {
  /** Repo-relative path with forward slashes. */
  readonly file: string;
  readonly line: number;
  /** The evidence text exactly as `tulis check --format json` gave it. */
  readonly text: string;
}

/** How many docs use one value, from the flag's `counts`. */
export interface ValueCount {
  readonly value: string;
  readonly docs: number;
}

/** One picked flag, with everything a person needs to judge it. */
export interface SampleFlag {
  /**
   * Stable ID: the first 16 hex characters of the SHA-256 of the JSON array
   * [corpus, file, checkId, start line, start col, end line, end col, found].
   * The pick takes the lowest keys, so the same flags give the same pick.
   */
  readonly key: string;
  /** Corpus name, as in corpora.json. */
  readonly corpus: string;
  /** The flagged page, repo-relative with forward slashes. */
  readonly file: string;
  /** First line of the flag's range (1-based). */
  readonly line: number;
  /** Tulis's check ID, for example `heading.case.h2plus`. */
  readonly checkId: string;
  /** The plain check name from the JSON `name` field. */
  readonly name: string;
  /**
   * The page's text on the flagged lines (start to end line), joined with
   * single spaces, trimmed, and cut to MAX_LINE_TEXT_CHARS with "..." added.
   */
  readonly lineText: string;
  /** The JSON `found` value. */
  readonly found: string;
  /** The JSON `expected` value (the house style). */
  readonly expected: string;
  /**
   * The JSON `confidence`, from 0 to 1. Absent in label files made before
   * scores existed.
   */
  readonly confidence?: number;
  /** The JSON `level`. Absent in label files made before scores existed. */
  readonly level?: SampleLevel;
  /** The JSON `suggestion`, when the flag has one. */
  readonly suggestion?: string;
  /** The JSON `counts`, most docs first, then by value. */
  readonly counts: readonly ValueCount[];
  /** The first EXAMPLES_PER_FLAG evidence entries. */
  readonly examples: readonly SampleExample[];
  /** A web link to the flagged line at the pinned commit. */
  readonly link: string;
}

/** A picked flag with the person's answer, once given. */
export interface LabelledFlag extends SampleFlag {
  readonly label?: Label;
  /** Optional free text from the labeller. */
  readonly note?: string;
}

/** What the sample maker found in one corpus. */
export interface SampleCorpusInfo {
  readonly name: string;
  /** The pinned commit the sample was made from (full ID). */
  readonly commit: string;
  /** Doc pages checked. */
  readonly docs: number;
  /** Flags raised on all of them, before the pick. */
  readonly flagsFound: number;
}

/** The whole label file. */
export interface LabelFile {
  readonly version: typeof LABEL_FILE_VERSION;
  /** The date the sample was made, YYYY-MM-DD. */
  readonly made: string;
  /** One entry per corpus in the sample, in sample order. */
  readonly corpora: readonly SampleCorpusInfo[];
  /** The picked flags, grouped by corpus in `corpora` order, then by key. */
  readonly flags: readonly LabelledFlag[];
  /**
   * Labelled flags from an earlier file that are no longer picked. Kept so
   * no answer is lost; never scored.
   */
  readonly retired: readonly LabelledFlag[];
}

/** One corpus's sample, as the sample maker returns it. */
export interface CorpusSample {
  readonly info: SampleCorpusInfo;
  /** At most the requested number of flags, sorted by key. */
  readonly flags: readonly SampleFlag[];
}

/** Counts behind one precision figure. */
export interface PrecisionLine {
  readonly right: number;
  readonly wrong: number;
  readonly unsure: number;
  readonly unlabelled: number;
  /** right / (right + wrong), or undefined when both are 0. */
  readonly precision?: number;
  /** Wilson 95% interval bounds for `precision`, when it is defined. */
  readonly low?: number;
  readonly high?: number;
}

/** The scorer's result. */
export interface PrecisionScore {
  readonly overall: PrecisionLine;
  /** In label file corpus order. */
  readonly byCorpus: readonly ({ readonly corpus: string } & PrecisionLine)[];
  /** Strong, hint, then flags with no level; a group with no flags is left out. */
  readonly byLevel: readonly ({
    readonly level: SampleLevel | "none";
  } & PrecisionLine)[];
  /** Most labelled (right + wrong) first, then by check ID. */
  readonly byCheck: readonly ({
    readonly checkId: string;
    readonly name: string;
  } & PrecisionLine)[];
}

/**
 * What precision would be if flags under a score were hidden. `cutoff` is in
 * hundredths (0 to 95). `shown` holds flags whose confidence is at least the
 * cut-off, `hidden` the rest. Flags with no confidence are left out.
 */
export interface CutoffLine {
  readonly cutoff: number;
  readonly shown: PrecisionLine;
  readonly hidden: PrecisionLine;
}
