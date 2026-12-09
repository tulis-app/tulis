/**
 * Shared shapes and settings for the corpus snapshots (`pnpm snapshots`).
 *
 * A snapshot records what Tulis reports and flags on one pinned corpus:
 * counts, check IDs, files and lines. It never stores text from the corpus;
 * any string that could come from a doc is replaced by a short fingerprint
 * (see scrub.ts), so a change is still noticed without copying the text.
 */

/** Bumped when the snapshot file layout changes, so old files are rejected. */
export const SNAPSHOT_FORMAT_VERSION = 1;

/** Pages checked with `tulis check --scope file` per corpus. */
export const PAGES_PER_CORPUS = 100;

/** Folder of the approved snapshot files, relative to the Tulis repo root. */
export const APPROVED_DIR = "scripts/snapshots/approved";

/** One pinned corpus as the snapshots use it. */
export interface SnapshotCorpus {
  /** Folder name under .cache/corpora/, the same as in corpora.json. */
  readonly name: string;
  /** Folder that holds the docs, repo-relative, no trailing slash. */
  readonly docsPath: string;
  /** The text of `.tulis/config.yaml` for the throwaway copy. */
  readonly configYaml: string;
}

function includeConfig(docsPath: string, extra: readonly string[]): string {
  return [
    "version: 1",
    "include:",
    `  - "${docsPath}/**/*.md"`,
    `  - "${docsPath}/**/*.mdx"`,
    ...extra,
    "",
  ].join("\n");
}

/** The corpora the snapshots use, by name. Each needs `pnpm corpora` first. */
export const SNAPSHOT_CORPORA: readonly SnapshotCorpus[] = [
  {
    name: "kubernetes-website",
    docsPath: "content/en/docs",
    configYaml: includeConfig("content/en/docs", [
      "docTypes:",
      "  frontmatterKey: content_type",
    ]),
  },
  {
    name: "gitlab",
    docsPath: "doc",
    configYaml: includeConfig("doc", [
      "docTypes:",
      "  rules:",
      "    - type: api",
      "      include:",
      '        - "doc/api/**"',
    ]),
  },
  {
    name: "dbt-docs",
    docsPath: "website/docs",
    configYaml: includeConfig("website/docs", []),
  },
  {
    name: "medplum",
    docsPath: "packages/docs/content/docs",
    configYaml: includeConfig("packages/docs/content/docs", []),
  },
  {
    name: "grafana",
    docsPath: "docs/sources",
    configYaml: includeConfig("docs/sources", []),
  },
  {
    name: "govuk-developer-docs",
    docsPath: "source",
    configYaml: includeConfig("source", []),
  },
];

/** The result of one `tulis check` run on a sampled page. */
export interface PageCheck {
  /** The page, repo-relative with forward slashes. */
  readonly file: string;
  /** The CLI's exit code. */
  readonly exitCode: number;
  /** The scrubbed JSON from stdout, or null when stdout was empty. */
  readonly result: unknown;
}

/** Everything recorded for one corpus. Written as one JSON file. */
export interface CorpusSnapshot {
  readonly formatVersion: typeof SNAPSHOT_FORMAT_VERSION;
  readonly corpus: string;
  /** The corpus commit the snapshot was made from (full ID). */
  readonly commit: string;
  /** The scrubbed JSON of `tulis report --format json`. */
  readonly report: unknown;
  /** One entry per sampled page, sorted by file. */
  readonly checks: readonly PageCheck[];
}
