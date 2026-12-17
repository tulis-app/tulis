import { diffLines } from "diff";
import type { GitRunner } from "../git/git-runner.js";
import { findMergeBase, resolveHead } from "../git/merge-base.js";
import { readFileAtCommit } from "../git/read-at-commit.js";
import { checkRelativePath } from "../paths/safe-path.js";
import { normaliseNewlines } from "../text/normalise-newlines.js";
import type { ChangedLines } from "./scope-model.js";

/**
 * The most edits (lines added plus lines removed) the comparison looks for.
 * Past it, the texts count as too different to compare. A realistic edit of a
 * page stays far below it; the limit keeps two unrelated files at the default
 * maximum file size from taking long.
 */
export const MAX_EDIT_LENGTH = 800;

/** Lines of `pageText` that are new or edited compared with `baseText`, 1-based, after BOM and CRLF normalisation. Undefined when the texts differ in too many places to compare cheaply. */
export function changedLineNumbers(
  baseText: string,
  pageText: string,
): ReadonlySet<number> | undefined {
  const parts = diffLines(
    normaliseNewlines(baseText),
    normaliseNewlines(pageText),
    {
      ignoreNewlineAtEof: true,
      maxEditLength: MAX_EDIT_LENGTH,
    },
  );
  if (parts === undefined) {
    return undefined;
  }
  const lines = new Set<number>();
  let next = 1;
  for (const part of parts) {
    if (part.removed) {
      continue;
    }
    if (part.added) {
      for (let i = 0; i < part.count; i++) {
        lines.add(next + i);
      }
    }
    next += part.count;
  }
  return lines;
}

export interface FindChangedLinesOptions {
  readonly runner: GitRunner;
  /** The prod commit (ProdRef.commit), a full object ID. */
  readonly prodCommit: string;
  /** Repo-relative with forward slashes. */
  readonly path: string;
  /** The page as the writer has it now. */
  readonly text: string;
  /** Base copies larger than this are not read. */
  readonly maxFileSize: number;
}

/** Finds the lines of the page the writer changed since the merge base of HEAD and the prod commit.
 * @throws SafePathError("bad-name") for an unclean path, before any git call. GitCommandError passes through. */
export async function findChangedLines(
  options: FindChangedLinesOptions,
): Promise<ChangedLines> {
  const { runner, prodCommit, path, text, maxFileSize } = options;
  checkRelativePath(path.split("/"));

  const head = await resolveHead(runner);
  if (head === undefined) {
    return { kind: "whole-file", reason: "no-head" };
  }
  const mergeBase = await findMergeBase(runner, head, prodCommit);
  if (mergeBase.kind === "none") {
    return { kind: "whole-file", reason: "no-merge-base" };
  }
  const base = mergeBase.commit;
  const file = await readFileAtCommit(runner, base, path, {
    maxBlobBytes: maxFileSize,
  });
  switch (file.kind) {
    case "not-found":
      return { kind: "new-file", base };
    case "not-a-file":
      return { kind: "whole-file", reason: "base-not-a-file" };
    case "too-large":
      return { kind: "whole-file", reason: "base-too-large" };
    case "missing-object":
      return { kind: "whole-file", reason: "base-missing-object" };
    case "content": {
      const lines = changedLineNumbers(file.content.toString("utf8"), text);
      if (lines === undefined) {
        return { kind: "whole-file", reason: "too-many-changes" };
      }
      return { kind: "changed", base, lines };
    }
  }
}
