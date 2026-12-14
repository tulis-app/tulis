import { createHash } from "node:crypto";
import type { SampleFlag } from "./precision-types.ts";

export interface FlagKeyParts {
  readonly corpus: string;
  readonly file: string;
  readonly checkId: string;
  readonly startLine: number;
  readonly startCol: number;
  readonly endLine: number;
  readonly endCol: number;
  readonly found: string;
}

const POSITION_SUFFIXES: readonly string[] = [".before-noun", ".elsewhere"];

/**
 * The check ID as hashed: a term check loses a trailing position suffix, so
 * flags labelled before the split keep their key.
 */
function keyCheckId(checkId: string): string {
  if (!checkId.startsWith("term.")) {
    return checkId;
  }
  for (const suffix of POSITION_SUFFIXES) {
    if (checkId.endsWith(suffix)) {
      return checkId.slice(0, -suffix.length);
    }
  }
  return checkId;
}

/** The first 16 hex characters of the SHA-256 of the flag's identity. */
export function flagKey(parts: FlagKeyParts): string {
  const identity = JSON.stringify([
    parts.corpus,
    parts.file,
    keyCheckId(parts.checkId),
    parts.startLine,
    parts.startCol,
    parts.endLine,
    parts.endCol,
    parts.found,
  ]);
  return createHash("sha256")
    .update(identity, "utf8")
    .digest("hex")
    .slice(0, 16);
}

function byKey(a: SampleFlag, b: SampleFlag): number {
  if (a.key < b.key) {
    return -1;
  }
  return a.key > b.key ? 1 : 0;
}

/**
 * Picks `count` flags by a stable rule: lowest keys first. The same flags
 * give the same answer in any input order. Flags with the same key count
 * once. The result is sorted by key.
 */
export function pickFlags(
  flags: readonly SampleFlag[],
  count: number,
): SampleFlag[] {
  const unique = new Map<string, SampleFlag>();
  for (const flag of flags) {
    if (!unique.has(flag.key)) {
      unique.set(flag.key, flag);
    }
  }
  return [...unique.values()].sort(byKey).slice(0, Math.max(0, count));
}

const COMMIT_PATTERN = /^[0-9a-f]{40}$/;
const NAME_PATTERN = /^[A-Za-z0-9._-]+$/;

function refuse(): never {
  throw new Error(
    "The corpus URL is not a GitHub or GitLab project, so no line link can be made.",
  );
}

/** The project path segments of a supported URL, without a `.git` ending. */
function projectSegments(repoUrl: string): { host: string; path: string[] } {
  const github = "https://github.com/";
  const gitlab = "https://gitlab.com/";
  let host: string;
  let rest: string;
  if (repoUrl.startsWith(github)) {
    host = "github";
    rest = repoUrl.slice(github.length);
  } else if (repoUrl.startsWith(gitlab)) {
    host = "gitlab";
    rest = repoUrl.slice(gitlab.length);
  } else {
    return refuse();
  }
  const path = rest.split("/");
  const last = path.length - 1;
  if (path[last]?.endsWith(".git") === true) {
    path[last] = path[last].slice(0, -".git".length);
  }
  const wellFormed =
    path.length >= 2 &&
    (host === "gitlab" || path.length === 2) &&
    path.every(
      (segment) =>
        NAME_PATTERN.test(segment) && segment !== "." && segment !== "..",
    );
  return wellFormed ? { host, path } : refuse();
}

/** A web link to one line of a file at a commit. Only builds a string. */
export function lineLink(
  repoUrl: string,
  commit: string,
  file: string,
  line: number,
): string {
  const { host, path } = projectSegments(repoUrl);
  if (!COMMIT_PATTERN.test(commit)) {
    throw new Error("The commit must be a full 40-character lowercase ID.");
  }
  if (!Number.isInteger(line) || line < 1) {
    throw new Error("The line number must be a positive whole number.");
  }
  const encodedFile = file.split("/").map(encodeURIComponent).join("/");
  const project = path.join("/");
  const blob = host === "github" ? "blob" : "-/blob";
  const base = host === "github" ? "https://github.com" : "https://gitlab.com";
  return `${base}/${project}/${blob}/${commit}/${encodedFile}?plain=1#L${String(line)}`;
}
