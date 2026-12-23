import {
  BaseCommitError,
  CacheError,
  ConfigError,
  GitCommandError,
  GitSetupError,
  NoProdRefError,
  TeamFileUseError,
  UnclearProdBranchError,
} from "@tulis/pena";
import { describe, expect, it } from "vitest";
import { CheckFileError } from "./commands/check-result.js";
import { DiscoverReviewFileError } from "./commands/discover-errors.js";
import { errorCode, type ErrorCode } from "./error-code.js";
import { MissingFolderError, NotGitRepoError } from "./error-message.js";

describe("errorCode", () => {
  it.each<[ErrorCode, unknown]>([
    ["page-not-usable", new CheckFileError("missing", "a.md")],
    ["base-not-usable", new BaseCommitError("x", "not-found")],
    ["review-file-problem", new DiscoverReviewFileError("r.yaml", "No.")],
    ["folder-not-usable", new MissingFolderError()],
    ["not-a-git-repo", new NotGitRepoError(undefined)],
    ["no-prod-branch", new NoProdRefError("main", ["refs/heads/main"])],
    ["unclear-prod-branch", new UnclearProdBranchError()],
    ["git-not-usable", new GitSetupError("not-found", "No git.")],
    ["team-file-problem", new TeamFileUseError(".tulis/variants.yaml", [])],
    ["team-file-problem", new ConfigError([])],
    ["cache-problem", new CacheError("not-a-real-folder")],
    ["git-failed", new GitCommandError("rev-parse", "exit", "No.")],
    ["unexpected", new Error("disk is full")],
    ["unexpected", "a thrown string"],
    ["unexpected", undefined],
  ])("gives %s", (code, error) => {
    expect(errorCode(error)).toBe(code);
  });
});
