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
import { openRepo } from "../repo-context.js";
import { writeLines, type CommandInput } from "./command-input.js";

const FAILED_EXIT_CODE = 2;

function twoDigits(n: number): string {
  return String(n).padStart(2, "0");
}

/** The writer's local day as "YYYY-MM-DD". */
function localDay(date: Date): string {
  return `${String(date.getFullYear()).padStart(4, "0")}-${twoDigits(date.getMonth() + 1)}-${twoDigits(date.getDate())}`;
}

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
      for (const line of dismissSavedMessages(name, total, outcome.fileName)) {
        io.stdout.write(`${line}\n`);
      }
      return 0;
    }
  }
}
