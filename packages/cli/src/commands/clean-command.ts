import { clearSavedData, findCacheLocation } from "@tulis/pena";
import { printJson } from "../json-output.js";
import { findRepo } from "../repo-context.js";
import { cleanedMessage } from "../setup-messages.js";
import { printLines, type CommandInput } from "./command-input.js";
import { cleanFields } from "./setup-json.js";

/**
 * `tulis clean`: deletes what Tulis saved in the git folder. It loads no team
 * files, so a broken one does not stop it, and it records nothing.
 */
export async function runCleanCommand(
  input: CommandInput,
  all: boolean,
): Promise<number> {
  const { io } = input;
  const { runner } = await findRepo(io);
  const location = await findCacheLocation(runner);
  const cleared = await clearSavedData(location, { stats: all });
  if (input.json) {
    printJson(input, [], cleanFields(cleared, all));
  } else {
    printLines(io, [cleanedMessage(cleared, all)]);
  }
  return 0;
}
