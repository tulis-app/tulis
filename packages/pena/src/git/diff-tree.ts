import type { GitRunner } from "./git-runner.js";
import {
  isSafeTreePath,
  type SkippedTreeEntry,
  type SkipReason,
} from "./list-tree.js";
import { checkObjectId } from "./ref-name.js";
import { classifyTreeMode, type TreeEntryKind } from "./tree-entry.js";

export type TreeChangeKind = "added" | "modified" | "deleted";

export interface TreeChange {
  /** Repo-relative path with "/" separators, exactly as stored in git. */
  readonly path: string;
  readonly kind: TreeChangeKind;
  /** Set for "modified" and "deleted". */
  readonly oldBlobId?: string;
  /** Set for "added" and "modified". */
  readonly newBlobId?: string;
}

export interface TreeDiff {
  /** Regular files only, in git's order. */
  readonly changes: readonly TreeChange[];
  readonly skipped: readonly SkippedTreeEntry[];
  /** Every path the diff names, in git's order: files, links, submodules and unsafe paths alike. */
  readonly paths: readonly string[];
}

export const ZERO_MODE = "000000";

// :<old mode> SP <new mode> SP <old id> SP <new id> SP <status>
export const RAW_RECORD =
  /^:(\d{6}) (\d{6}) ([0-9a-f]{40}|[0-9a-f]{64}) ([0-9a-f]{40}|[0-9a-f]{64}) ([ADMT])$/;

const BAD_RECORD = "Unexpected record in git diff-tree output";

export function isRegularFile(kind: TreeEntryKind | undefined): boolean {
  return kind === "file" || kind === "executable";
}

export function linkReason(
  kind: TreeEntryKind | undefined,
): SkipReason | undefined {
  return kind === "symlink" || kind === "submodule" ? kind : undefined;
}

/** Checks a mode and its id agree: absent mode with all-zero id, anything else with a real id. Returns the kind. */
export function checkSide(mode: string, id: string): TreeEntryKind | undefined {
  const absent = mode === ZERO_MODE;
  const kind = classifyTreeMode(mode);
  if (!absent && kind === undefined) {
    throw new Error(BAD_RECORD);
  }
  const zeroId = /^0+$/.test(id);
  if (absent !== zeroId) {
    throw new Error(BAD_RECORD);
  }
  return kind;
}

/**
 * The change to a regular file that one raw record describes, or undefined
 * when neither side is a regular file. A file that became a link counts as
 * deleted; a link that became a file counts as added.
 */
export function regularFileChange(
  path: string,
  oldKind: TreeEntryKind | undefined,
  newKind: TreeEntryKind | undefined,
  oldId: string,
  newId: string,
): TreeChange | undefined {
  const oldFile = isRegularFile(oldKind);
  const newFile = isRegularFile(newKind);
  if (oldFile && newFile) {
    return { path, kind: "modified", oldBlobId: oldId, newBlobId: newId };
  }
  if (newFile) {
    return { path, kind: "added", newBlobId: newId };
  }
  if (oldFile) {
    return { path, kind: "deleted", oldBlobId: oldId };
  }
  return undefined;
}

/** Parses `git diff-tree -r -z --raw --no-renames --no-abbrev` output. Throws Error on a malformed record (message without raw output). */
export function parseDiffTree(output: string): TreeDiff {
  const changes: TreeChange[] = [];
  const skipped: SkippedTreeEntry[] = [];
  const paths: string[] = [];
  const parts = output.split("\0");
  // Only the single empty string after the final NUL is ignored.
  if (parts[parts.length - 1] === "") {
    parts.pop();
  }
  if (parts.length % 2 !== 0) {
    throw new Error(BAD_RECORD);
  }
  for (let i = 0; i < parts.length; i += 2) {
    const match = RAW_RECORD.exec(parts[i] ?? "");
    const path = parts[i + 1] ?? "";
    if (match === null || path === "") {
      throw new Error(BAD_RECORD);
    }
    const [, oldMode = "", newMode = "", oldId = "", newId = ""] = match;
    const oldKind = checkSide(oldMode, oldId);
    const newKind = checkSide(newMode, newId);
    paths.push(path);

    if (!isSafeTreePath(path)) {
      // A deleted entry is gone, as listTree would not list it.
      if (newMode !== ZERO_MODE) {
        skipped.push({ path, reason: "unsafe-path" });
      }
      continue;
    }
    const change = regularFileChange(path, oldKind, newKind, oldId, newId);
    if (change !== undefined) {
      changes.push(change);
    }
    const newLink = linkReason(newKind);
    if (newLink !== undefined) {
      skipped.push({ path, reason: newLink });
    }
  }
  return { changes, skipped, paths };
}

/** Lists the regular files added, modified or deleted between two commits, in git's order. Renames show as a delete plus an add. Rejects with Error if either commit is not a full object ID (before running git), and with GitCommandError if git fails. */
export async function diffTrees(
  runner: GitRunner,
  fromCommit: string,
  toCommit: string,
): Promise<TreeDiff> {
  checkObjectId(fromCommit);
  checkObjectId(toCommit);
  const output = await runner.run("diff-tree", [
    "-r",
    "-z",
    "--raw",
    "--no-renames",
    "--no-abbrev",
    fromCommit,
    toCommit,
  ]);
  return parseDiffTree(output);
}
