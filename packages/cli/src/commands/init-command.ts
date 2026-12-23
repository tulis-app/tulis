import { configFileExists, detectSetup, writeSetup } from "@tulis/pena";
import { FAILED_EXIT_CODE, failWithJson, printJson } from "../json-output.js";
import { findRepo } from "../repo-context.js";
import {
  alreadySetUpMessage,
  setupNotSavedMessage,
  setupSavedLines,
} from "../setup-messages.js";
import { styleFor } from "../style.js";
import { printLines, writeLines, type CommandInput } from "./command-input.js";
import { initFields } from "./setup-json.js";

/**
 * `tulis init`: saves what it finds in `.tulis/config.yaml`. It loads no team
 * files, so a broken one does not stop it, and it records nothing.
 */
export async function runInitCommand(input: CommandInput): Promise<number> {
  const { io } = input;
  const { root, runner } = await findRepo(io);
  const alreadyPresent = (): number => {
    if (input.json) {
      printJson(input, [], initFields(undefined));
    } else {
      printLines(io, [alreadySetUpMessage()]);
    }
    return 0;
  };
  if (await configFileExists(root)) {
    return alreadyPresent();
  }
  const setup = await detectSetup(runner);
  const outcome = await writeSetup(root, setup);
  switch (outcome.status) {
    case "written":
      if (input.json) {
        printJson(input, [], initFields(setup));
        return 0;
      }
      printLines(io, setupSavedLines(setup, styleFor(io.stdout, io.env)));
      return 0;
    case "already-present":
      return alreadyPresent();
    case "refused": {
      const message = setupNotSavedMessage(outcome.reason);
      if (input.json) {
        return failWithJson(input, { code: "not-saved", message });
      }
      writeLines(io, [message]);
      return FAILED_EXIT_CODE;
    }
  }
}
