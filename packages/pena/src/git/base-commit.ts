import { isNotFoundExit, type GitRunner } from "./git-runner.js";
import { isValidBranchName, parseSingleCommitId } from "./ref-name.js";
import { toSafeText } from "./safe-text.js";

export type BaseCommitProblem =
  /** Not a commit ID, HEAD or a branch or tag name Tulis accepts. */
  | "bad-name"
  /** Git has no single commit of that name in this clone. */
  | "not-found";

export class BaseCommitError extends Error {
  /** The name as given, raw. */
  readonly typed: string;
  readonly reason: BaseCommitProblem;

  constructor(typed: string, reason: BaseCommitProblem) {
    super(`Cannot use "${toSafeText(typed)}" as a commit: ${reason}.`);
    this.name = "BaseCommitError";
    this.typed = typed;
    this.reason = reason;
  }
}

/**
 * The full commit ID for a commit ID (full or short), `HEAD`, or a branch or
 * tag name. A name that is both a branch and a tag means what git says it
 * means.
 *
 * @throws BaseCommitError("bad-name") before git runs, or ("not-found") when
 * there is no such commit. GitCommandError passes through for other failures.
 */
export async function resolveBaseCommit(
  runner: GitRunner,
  typed: string,
): Promise<string> {
  // Short and full commit IDs also pass the branch name rules.
  if (typed !== "HEAD" && !isValidBranchName(typed)) {
    throw new BaseCommitError(typed, "bad-name");
  }
  let output: string;
  try {
    output = await runner.run("rev-parse", [
      "-q",
      "--verify",
      `${typed}^{commit}`,
    ]);
  } catch (error) {
    if (isNotFoundExit(error)) {
      throw new BaseCommitError(typed, "not-found");
    }
    throw error;
  }
  return parseSingleCommitId(output, "rev-parse");
}
