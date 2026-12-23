import {
  BaseCommitError,
  CacheError,
  GitCommandError,
  GitSetupError,
  NoProdRefError,
  TeamFileUseError,
  UnclearProdBranchError,
} from "@tulis/pena";
import { CheckFileError } from "./commands/check-result.js";
import { DiscoverReviewFileError } from "./commands/discover-errors.js";
import { MissingFolderError, NotGitRepoError } from "./error-message.js";

/**
 * The fixed name of every reason a command can stop with exit code 2. Scripts
 * compare these, so a code is never renamed or given a second meaning.
 */
export type ErrorCode =
  | "usage"
  | "git-not-usable"
  | "git-failed"
  | "folder-not-usable"
  | "not-a-git-repo"
  | "no-prod-branch"
  | "unclear-prod-branch"
  | "team-file-problem"
  | "page-not-usable"
  | "base-not-usable"
  | "page-changed"
  | "page-not-utf8"
  | "cache-problem"
  | "review-file-problem"
  | "unknown-check"
  | "team-choice"
  | "no-writer-name"
  | "not-saved"
  | "stats-damaged"
  | "stats-from-newer-version"
  | "no-suggestions-yet"
  | "unknown-pair"
  | "id-taken"
  | "unexpected";

/** The code for an error a command threw. */
export function errorCode(error: unknown): ErrorCode {
  if (error instanceof CheckFileError) return "page-not-usable";
  if (error instanceof BaseCommitError) return "base-not-usable";
  if (error instanceof DiscoverReviewFileError) return "review-file-problem";
  if (error instanceof MissingFolderError) return "folder-not-usable";
  if (error instanceof NotGitRepoError) return "not-a-git-repo";
  if (error instanceof NoProdRefError) return "no-prod-branch";
  if (error instanceof UnclearProdBranchError) return "unclear-prod-branch";
  if (error instanceof GitSetupError) return "git-not-usable";
  if (error instanceof TeamFileUseError) return "team-file-problem";
  if (error instanceof CacheError) return "cache-problem";
  if (error instanceof GitCommandError) return "git-failed";
  return "unexpected";
}
