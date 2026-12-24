import {
  chosenTermFor,
  dismissCheck,
  knownCheckNames,
  loadDecisions,
  sumDismissals,
} from "@tulis/pena";
import {
  dismissNoWriterNameMessage,
  dismissNotSavedMessage,
  dismissRefusedMessage,
  dismissSavedMessages,
  dismissTeamChoiceMessage,
  dismissUnknownNameMessage,
} from "../dismiss-messages.js";
import { FAILED_EXIT_CODE, failWithJson, printJson } from "../json-output.js";
import { localDay } from "../local-day.js";
import { recordUsage } from "../record-usage.js";
import { openRepo } from "../repo-context.js";
import { styleFor } from "../style.js";
import { printLines, writeLines, type CommandInput } from "./command-input.js";
import { dismissSavedFields } from "./dismiss-json.js";

/** `tulis dismiss <check name>`: records one dismissal under the writer's git user name. */
export async function runDismissCommand(
  input: CommandInput,
  name: string,
): Promise<number> {
  const { io } = input;
  const repo = await openRepo(io);

  // Every name in this set is a valid check ID, so this also refuses anything
  // else a writer could type, including text that looks like an option.
  if (!knownCheckNames(repo.groups).has(name)) {
    const message = dismissUnknownNameMessage(name);
    if (input.json) {
      return failWithJson(input, { code: "unknown-check", message });
    }
    writeLines(io, [message]);
    return FAILED_EXIT_CODE;
  }

  // A dismissal never hides a chosen term, so don't record one.
  const chosen = chosenTermFor(name, repo.groups);
  if (chosen !== undefined) {
    const message = dismissTeamChoiceMessage(name, chosen);
    if (input.json) {
      const code = "team-choice";
      return failWithJson(input, { code, message }, repo.notes);
    }
    writeLines(io, [message, ...repo.notes]);
    return FAILED_EXIT_CODE;
  }

  const before = await loadDecisions(repo.root);
  // In JSON these go in `warnings` instead, with the result or the error.
  const warnings = [...repo.notes, ...before.warnings];
  if (input.json) {
    // Kept for the error object, should the run stop before its result.
    input.collected.push(...warnings);
  } else {
    writeLines(io, warnings);
  }

  const outcome = await dismissCheck(
    repo.root,
    repo.runner,
    name,
    localDay(input.now()),
  );
  switch (outcome.kind) {
    case "no-writer-name": {
      const message = dismissNoWriterNameMessage();
      if (input.json) {
        const code = "no-writer-name";
        return failWithJson(input, { code, message }, warnings);
      }
      writeLines(io, [message]);
      return FAILED_EXIT_CODE;
    }
    case "refused": {
      // The warnings above name the files whose problems they hold.
      const message = before.filesWithProblems.has(outcome.fileName)
        ? dismissRefusedMessage(outcome.fileName)
        : dismissNotSavedMessage(outcome.fileName, outcome.reason);
      if (input.json) {
        const code = "not-saved";
        return failWithJson(input, { code, message }, warnings);
      }
      writeLines(io, [message]);
      return FAILED_EXIT_CODE;
    }
    case "saved": {
      const after = await loadDecisions(repo.root);
      const total = sumDismissals(after.writers).get(name) ?? 0;
      if (input.json) {
        printJson(
          input,
          warnings,
          dismissSavedFields(name, total, outcome.fileName),
        );
      } else {
        printLines(
          io,
          dismissSavedMessages(
            name,
            total,
            outcome.fileName,
            styleFor(io.stdout, io.env),
          ),
        );
      }
      await recordUsage(input, repo, { kind: "dismiss", check: name });
      return 0;
    }
  }
}
