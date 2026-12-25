/**
 * Finds and reads the writer's page in the working tree, through
 * the shared path check: the page must be a regular file inside the repo,
 * reached with no links on the way.
 */

import type { Stats } from "node:fs";
import { lstat, realpath, stat } from "node:fs/promises";
import { relative, resolve, sep } from "node:path";
import { readRegularFileCapped } from "../paths/safe-file.js";
import {
  checkRelativePath,
  isInside,
  isMissingError,
  resolveForRead,
  resolveRealRoot,
  SafePathError,
  type SafePathProblem,
} from "../paths/safe-path.js";

export interface ReadPageFileOptions {
  /** The repo's working tree root (git rev-parse --show-toplevel). */
  readonly repoRoot: string;
  /** Absolute path to the page, as the writer named it. */
  readonly absolutePath: string;
  /** Pages larger than this many bytes are not read. */
  readonly maxFileSize: number;
}

export type PageFileRead =
  | {
      readonly kind: "read";
      /** Repo-relative with forward slashes, with each name spelled as stored on disk. */
      readonly path: string;
      /** The file's bytes decoded as UTF-8, the same way the indexer decodes blobs. */
      readonly text: string;
    }
  | {
      readonly kind: "too-large";
      /** Repo-relative with forward slashes, as for "read". */
      readonly path: string;
      /** Size in bytes. */
      readonly size: number;
    }
  /** Nothing exists at the path. */
  | { readonly kind: "missing" }
  /** It exists but is a folder or another non-regular file. */
  | { readonly kind: "not-a-file" }
  /** The page, or a folder on the way to it, is a symbolic link (or junction). */
  | { readonly kind: "link" }
  /** The path resolves outside the repo root. */
  | { readonly kind: "outside-repo" }
  /** A name on the way is not allowed (control character, `..` left after resolving, too long). */
  | { readonly kind: "bad-name" };

/** Why the path cannot be used as a page. */
type PageFileProblem = Extract<
  PageFileRead,
  {
    kind: "missing" | "not-a-file" | "link" | "outside-repo" | "bad-name";
  }
>;

/** Finds the page's repo path through the same checks as readPageFile, without reading it. */
export type PageFilePlace =
  { readonly kind: "found"; readonly path: string } | PageFileProblem;

type FoundPage =
  | {
      readonly kind: "found";
      readonly path: string;
      /** The checked path on disk. */
      readonly file: string;
      readonly size: number;
    }
  | PageFileProblem;

/** Proves the page is a regular file inside the repo, reached with no links. */
async function findPage(
  options: Pick<ReadPageFileOptions, "repoRoot" | "absolutePath">,
): Promise<FoundPage> {
  const realRoot = await resolveRealRoot(options.repoRoot);

  let info: Stats;
  try {
    info = await lstat(options.absolutePath);
  } catch (error) {
    if (isMissingError(error)) return { kind: "missing" };
    throw error;
  }
  if (info.isSymbolicLink()) return { kind: "link" };

  try {
    // realpath below follows folder links, so first look at the names the
    // writer typed: a link folder on the way is refused, even to a folder
    // inside the repo.
    const typed = typedSegments(options, realRoot);
    if (typed !== undefined) {
      await resolveForRead(realRoot, typed, { allowLinks: false });
    }
  } catch (error) {
    if (error instanceof SafePathError) return fromProblem(error.problem);
    throw error;
  }

  // realpath gives each name as stored on disk, so a path typed in another
  // case on a case-insensitive disk comes back with the stored spelling.
  let realFile: string;
  try {
    realFile = await realpath(options.absolutePath);
  } catch (error) {
    if (isMissingError(error)) return { kind: "missing" };
    throw error;
  }
  if (!isInside(realRoot, realFile)) return { kind: "outside-repo" };

  const segments = relative(realRoot, realFile).split(sep);
  try {
    checkRelativePath(segments);
    const resolved = await resolveForRead(realRoot, segments, {
      allowLinks: false,
    });
    if (resolved === undefined) return { kind: "missing" };
    const path = segments.join("/");
    const real = await stat(resolved);
    if (!real.isFile()) return { kind: "not-a-file" };
    return { kind: "found", path, file: resolved, size: real.size };
  } catch (error) {
    if (error instanceof SafePathError) return fromProblem(error.problem);
    throw error;
  }
}

/**
 * Never throws for a problem with the page path; rejects only when the repo
 * root itself cannot be read, or for an unexpected file system error.
 */
export async function locatePageFile(
  options: Pick<ReadPageFileOptions, "repoRoot" | "absolutePath">,
): Promise<PageFilePlace> {
  const place = await findPage(options);
  return place.kind === "found" ? { kind: "found", path: place.path } : place;
}

/**
 * Never throws for a problem with the page path; rejects only when the repo
 * root itself cannot be read, or for an unexpected file system error.
 */
export async function readPageFile(
  options: ReadPageFileOptions,
): Promise<PageFileRead> {
  const place = await findPage(options);
  if (place.kind !== "found") return place;
  const { path, file, size } = place;
  if (size > options.maxFileSize) return { kind: "too-large", path, size };
  try {
    const bytes = await readCapped(file, options.maxFileSize);
    if (bytes === "grew") {
      // The file grew after the size check above.
      const grown = Math.max((await stat(file)).size, options.maxFileSize + 1);
      return { kind: "too-large", path, size: grown };
    }
    return { kind: "read", path, text: bytes.toString("utf8") };
  } catch (error) {
    if (error instanceof SafePathError) return fromProblem(error.problem);
    throw error;
  }
}

async function readCapped(
  file: string,
  maxBytes: number,
): Promise<Buffer | "grew"> {
  try {
    return await readRegularFileCapped(file, maxBytes);
  } catch (error) {
    if (error instanceof SafePathError && error.problem === "too-large") {
      return "grew";
    }
    throw error;
  }
}

/** The typed path below the repo root (as given or as resolved), if it is below it. */
function typedSegments(
  options: Pick<ReadPageFileOptions, "repoRoot" | "absolutePath">,
  realRoot: string,
): string[] | undefined {
  const target = resolve(options.absolutePath);
  for (const base of [resolve(options.repoRoot), realRoot]) {
    if (isInside(base, target)) return relative(base, target).split(sep);
  }
  return undefined;
}

function fromProblem(problem: SafePathProblem): PageFileProblem {
  switch (problem) {
    case "link-refused":
    case "not-a-real-folder":
      return { kind: "link" };
    case "outside-root":
      return { kind: "outside-repo" };
    case "bad-name":
      return { kind: "bad-name" };
    case "not-a-file":
      return { kind: "not-a-file" };
    case "too-large":
    case "root-unreadable":
      throw new Error("The page could not be read.");
  }
}
