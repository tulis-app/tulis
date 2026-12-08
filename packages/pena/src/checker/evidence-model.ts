import type { CountsScope } from "./check-model.js";

/** Most evidence lines shown for one check. */
export const MAX_CHECK_EVIDENCE = 5;

/** When each prod doc last changed on the prod branch, as far as the history read got. */
export interface LastChangedDates {
  /** Doc path to the committer time (Unix seconds) of the newest first-parent commit that changed it. */
  readonly dates: ReadonlyMap<string, number>;
  /**
   * "complete": every wanted path was dated, or the history ran out.
   * "limited": the time or commit limit stopped the read first.
   * "unavailable": git failed or its output could not be read; `dates` is empty.
   */
  readonly status: "complete" | "limited" | "unavailable";
}

/** One check's winner, in the counts the verdict was decided on. */
export interface CheckEvidenceRequest {
  readonly dimension: string;
  /** The verdict's winner. */
  readonly value: string;
  readonly scope: CountsScope;
}

/** One prod doc that uses the winner, and the first line where it does. */
export interface EvidenceLine {
  /** Repo-relative path, as in the index. */
  readonly file: string;
  /** 1-based line of the first observation with this value. */
  readonly line: number;
  /** That observation's evidence text. */
  readonly text: string;
}

/** The first observation of one (dimension, value) in a stored analysis. */
export interface StoredLine {
  readonly line: number;
  readonly text: string;
}

/** Where a doc's first sentence for a wanted template sits (offsets into the parsed source). */
export interface StoredTemplateLine {
  readonly line: number;
  readonly start: number;
  readonly end: number;
}

/** What evidence needs from one blob's stored analysis. */
export interface StoredLines {
  readonly syntax: string;
  /** Keyed by storedLineKey(dimension, value). */
  readonly lines: ReadonlyMap<string, StoredLine>;
  /** Keyed by templateHash of a wanted template; absent when none were wanted. */
  readonly templates?: ReadonlyMap<string, StoredTemplateLine>;
}

/** Lookup key for a (dimension, value) pair; never a joined string. */
export function storedLineKey(dimension: string, value: string): string {
  return JSON.stringify([dimension, value]);
}

/** Evidence picked for a page's checks. */
export interface CheckEvidence {
  /** Up to MAX_CHECK_EVIDENCE lines, in the order picked; empty when none. */
  get(request: CheckEvidenceRequest): readonly EvidenceLine[];
  /**
   * Up to MAX_CHECK_EVIDENCE docs that use the template with this
   * templateHash, repo-wide evidence order, each with its first sentence
   * that settles to it (`text` is that sentence as written, made like
   * Observation.text); empty when none or not asked for.
   */
  getTemplate(hash: string): readonly EvidenceLine[];
  /** Docs read for evidence whose stored analysis was missing, damaged or of another syntax. */
  readonly unavailableDocs: number;
  /** How far the history read got when ordering the docs. */
  readonly datesStatus: LastChangedDates["status"];
}
