import type { DocType } from "../doc-types/resolve-doc-type.js";
import type { ObservationCounts } from "../indexer/aggregate.js";

/** The page's prod copy as the index counted it, to subtract before checking. */
export interface ProdCopy {
  /** The doc type the index counted the copy under (its `index.docs` entry). */
  readonly docType: DocType;
  /** The copy's counts with heading case settled on `index.properNouns`. */
  readonly counts: ObservationCounts;
  /** The copy's recency weight, as the index counted it. */
  readonly weight: number;
  /**
   * The copy's sentence templates, settled with `index.properNounForms`, in
   * document order: the page's own sentences, left out of the
   * common-pattern counts.
   */
  readonly templates: readonly string[];
}

/** Why there is no prod copy to subtract. */
export type NoProdCopyReason =
  /** The path is not among `index.docs`: a new page. */
  | "new-path"
  /** The prod copy was skipped, too large or missing, so it is not in the counts. */
  | "not-counted";

/** Why the prod copy is counted but could not be loaded again. */
export type ProdCopyProblem =
  /** No usable cache entry, and git no longer has the blob. */
  | "missing-object"
  /** No usable cache entry, and the blob is now over `maxFileSize`. */
  | "too-large"
  /** No usable cache entry, and analysing the blob again skipped it. */
  | "skipped";

export type ProdCopyResult =
  | { readonly kind: "found"; readonly copy: ProdCopy }
  | { readonly kind: "none"; readonly reason: NoProdCopyReason }
  /** Counted but not loadable: check with the counts as they are, and warn. */
  | { readonly kind: "unavailable"; readonly problem: ProdCopyProblem };

/** Why changed lines could not be found, so the whole page is checked. */
export type WholeFileReason =
  /** HEAD has no commit yet. */
  | "no-head"
  /** `git merge-base` found no common commit (unrelated or cut-off history). */
  | "no-merge-base"
  /** At the merge base the path is a folder, link or submodule. */
  | "base-not-a-file"
  /** The base copy is over `maxFileSize`. */
  | "base-too-large"
  /** Git does not have the base copy (partial clone). */
  | "base-missing-object"
  /** The two versions differ in too many places to compare cheaply. */
  | "too-many-changes";

/** Which lines of the page the writer changed. */
export type ChangedLines =
  /** The path does not exist at the merge base: every line is new. */
  | { readonly kind: "new-file"; readonly base: string }
  | {
      readonly kind: "changed";
      /** The merge base commit compared against. */
      readonly base: string;
      /** 1-based line numbers of the page text that are new or edited. */
      readonly lines: ReadonlySet<number>;
    }
  /** Check the whole page and show a warning. */
  | { readonly kind: "whole-file"; readonly reason: WholeFileReason };
