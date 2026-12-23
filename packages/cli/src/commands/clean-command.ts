import { clearSavedData, findCacheLocation } from "@tulis/pena";
import { findRepo } from "../repo-context.js";
import { cleanedMessage } from "../setup-messages.js";
import { printLines, type CommandInput } from "./command-input.js";

/**
 * `tulis clean`: deletes what Tulis saved in the git folder. It loads no team
 * files, so a broken one does not stop it, and it records nothing.
 */
export async function runCleanCommand(
  { io }: CommandInput,
  all: boolean,
): Promise<number> {
  const { runner } = await findRepo(io);
  const location = await findCacheLocation(runner);
  const cleared = await clearSavedData(location, { stats: all });
  printLines(io, [cleanedMessage(cleared, all)]);
  return 0;
}
