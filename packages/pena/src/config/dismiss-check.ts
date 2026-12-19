import { isCheckId } from "../check-id.js";
import { readGitUserName } from "../git/writer-name.js";
import type { GitRunner } from "../git/git-runner.js";
import { recordDismissal } from "./edit-decisions.js";
import { decisionsFileName } from "./writer-file.js";

export type DismissOutcome =
  | { readonly kind: "saved"; readonly fileName: string }
  | { readonly kind: "no-writer-name" }
  | {
      readonly kind: "refused";
      readonly fileName: string;
      /** One plain sentence, safe to show. */
      readonly reason: string;
    };

/**
 * Records one dismissal of `check` under the writer's git user name.
 * `day` is the writer's local date as "YYYY-MM-DD".
 *
 * @throws TypeError when `check` is not a check ID (before git runs).
 */
export async function dismissCheck(
  repoRoot: string,
  runner: GitRunner,
  check: string,
  day: string,
): Promise<DismissOutcome> {
  if (!isCheckId(check)) {
    throw new TypeError("check is not a check ID");
  }
  const name = await readGitUserName(runner);
  const fileName = name === undefined ? undefined : decisionsFileName(name);
  if (fileName === undefined) {
    return { kind: "no-writer-name" };
  }
  const outcome = await recordDismissal(repoRoot, fileName, check, day);
  switch (outcome.status) {
    case "written":
      return { kind: "saved", fileName };
    case "refused":
      return { kind: "refused", fileName, reason: outcome.reason };
    case "already-present":
      // recordDismissal never returns this; seeing it is a programming mistake.
      throw new Error("recordDismissal returned already-present.");
  }
}
