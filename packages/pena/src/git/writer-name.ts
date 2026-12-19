import { GIT_CONFIG_QUERIES, isNotFoundExit } from "./git-runner.js";
import type { GitRunner } from "./git-runner.js";

/**
 * The writer's git user name, or undefined when it is not set. Runs one fixed
 * lookup; any other git failure is thrown, so real problems are not hidden.
 */
export async function readGitUserName(
  runner: GitRunner,
): Promise<string | undefined> {
  let output: string;
  try {
    output = await runner.run("config", [...GIT_CONFIG_QUERIES.userName]);
  } catch (error) {
    if (isNotFoundExit(error)) {
      return undefined;
    }
    throw error;
  }
  // With -z, git ends the value with one NUL byte; nothing else is removed.
  return output.endsWith("\0") ? output.slice(0, -1) : output;
}
