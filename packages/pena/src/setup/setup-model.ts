import { DEFAULT_CONFIG } from "../config/config-defaults.js";
import type { ProdRef } from "../git/prod-ref.js";

export interface DetectedDocTypes {
  readonly from: "frontmatter" | "folders" | "none";
  /** Set only when from is "frontmatter". */
  readonly key: string | undefined;
  /** Most pages first, then by name. */
  readonly types: readonly { readonly type: string; readonly docs: number }[];
}

export interface DetectedSetup {
  readonly prodRef: ProdRef;
  /** For example "content/en/docs", or undefined when every page is kept. */
  readonly docsFolder: string | undefined;
  /** Pages kept. */
  readonly docCount: number;
  /** Pages outside docsFolder. */
  readonly leftOut: number;
  /** The folder holding more than half of the left-out pages; `all` when it holds every one. */
  readonly leftOutMostly:
    { readonly folder: string; readonly all: boolean } | undefined;
  readonly docTypes: DetectedDocTypes;
}

export class UnclearProdBranchError extends Error {
  constructor() {
    super(
      "Can't tell which branch is prod. Set prodBranch in .tulis/config.yaml.",
    );
    this.name = "UnclearProdBranchError";
  }
}

/** The include patterns that keep the pages in `docsFolder`. */
export function includeGlobs(
  docsFolder: string | undefined,
): readonly string[] {
  return docsFolder === undefined
    ? DEFAULT_CONFIG.include
    : [`${docsFolder}/**/*.md`, `${docsFolder}/**/*.mdx`];
}

/** How many times each name was given. Names are untrusted, so this is a Map. */
export function countNames(
  names: Iterable<string | undefined>,
): ReadonlyMap<string, number> {
  const counts = new Map<string, number>();
  for (const name of names) {
    if (name !== undefined) {
      counts.set(name, (counts.get(name) ?? 0) + 1);
    }
  }
  return counts;
}
