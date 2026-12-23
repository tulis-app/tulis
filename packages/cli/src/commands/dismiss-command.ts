import {
  chosenTermFor,
  dismissCheck,
  knownCheckNames,
  loadDecisions,
  sumDismissals,
} from "@tulis/pena";
import {
  dismissNoWriterNameMessage,
  dismissRefusedMessage,
  dismissSavedMessages,
  dismissTeamChoiceMessage,
  dismissUnknownNameMessage,
} from "../dismiss-messages.js";
import { localDay } from "../local-day.js";
import { recordUsage } from "../record-usage.js";
import { openRepo } from "../repo-context.js";
import { styleFor } from "../style.js";
import { printLines, writeLines, type CommandInput } from "./command-input.js";

const FAILED_EXIT_CODE = 2;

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
    writeLines(io, [dismissUnknownNameMessage(name)]);
    return FAILED_EXIT_CODE;
  }

  // A dismissal never hides a chosen term, so don't record one.
  const chosen = chosenTermFor(name, repo.groups);
  if (chosen !== undefined) {
    writeLines(io, [dismissTeamChoiceMessage(name, chosen), ...repo.notes]);
    return FAILED_EXIT_CODE;
  }

  const before = await loadDecisions(repo.root);
  writeLines(io, [...repo.notes, ...before.warnings]);

  const outcome = await dismissCheck(
    repo.root,
    repo.runner,
    name,
    localDay(input.now()),
  );
  switch (outcome.kind) {
    case "no-writer-name":
      writeLines(io, [dismissNoWriterNameMessage()]);
      return FAILED_EXIT_CODE;
    case "refused":
      writeLines(io, [dismissRefusedMessage(outcome.fileName)]);
      return FAILED_EXIT_CODE;
    case "saved": {
      const after = await loadDecisions(repo.root);
      const total = sumDismissals(after.writers).get(name) ?? 0;
      printLines(
        io,
        dismissSavedMessages(
          name,
          total,
          outcome.fileName,
          styleFor(io.stdout, io.env),
        ),
      );
      await recordUsage(input, repo, { kind: "dismiss", check: name });
      return 0;
    }
  }
}
