import { configFileExists, detectSetup, writeSetup } from "@tulis/pena";
import { findRepo } from "../repo-context.js";
import {
  alreadySetUpMessage,
  setupNotSavedMessage,
  setupSavedLines,
} from "../setup-messages.js";
import { styleFor } from "../style.js";
import { printLines, writeLines, type CommandInput } from "./command-input.js";

const FAILED_EXIT_CODE = 2;

/**
 * `tulis init`: saves what it finds in `.tulis/config.yaml`. It loads no team
 * files, so a broken one does not stop it, and it records nothing.
 */
export async function runInitCommand({ io }: CommandInput): Promise<number> {
  const { root, runner } = await findRepo(io);
  if (await configFileExists(root)) {
    printLines(io, [alreadySetUpMessage()]);
    return 0;
  }
  const setup = await detectSetup(runner);
  const outcome = await writeSetup(root, setup);
  switch (outcome.status) {
    case "written":
      printLines(io, setupSavedLines(setup, styleFor(io.stdout, io.env)));
      return 0;
    case "already-present":
      printLines(io, [alreadySetUpMessage()]);
      return 0;
    case "refused":
      writeLines(io, [setupNotSavedMessage(outcome.reason)]);
      return FAILED_EXIT_CODE;
  }
}
