import {
  addConfirmedGroup,
  addRejectedGroup,
  currentPendingGroups,
  findCacheLocation,
  readSavedPendingGroups,
  seedGroupsSwitchedOff,
  toConfirmedGroup,
  type PendingGroup,
  type PendingGroups,
  type TeamFileEditOutcome,
} from "@tulis/pena";
import type { ErrorCode } from "../error-code.js";
import { FAILED_EXIT_CODE, failWithJson, printJson } from "../json-output.js";
import { recordUsage } from "../record-usage.js";
import { openRepo, type RepoContext } from "../repo-context.js";
import {
  variantsAcceptedLines,
  variantsAlreadyRejectedMessage,
  variantsIdTakenMessage,
  variantsListLines,
  variantsNoneMessage,
  variantsNotLookedMessage,
  variantsRefusedMessage,
  variantsRejectedLines,
  variantsUnknownIdMessage,
} from "../variants-messages.js";
import { styleFor } from "../style.js";
import { printLines, writeLines, type CommandInput } from "./command-input.js";
import {
  variantsAcceptedFields,
  variantsListFields,
  variantsRejectedFields,
} from "./variants-json.js";

/** The saved list, filtered against today's word groups; undefined when `tulis index` has not saved one. */
export async function readCurrent(
  repo: RepoContext,
): Promise<PendingGroups | undefined> {
  const location = await findCacheLocation(repo.runner);
  const saved = await readSavedPendingGroups(location);
  if (saved === undefined) return undefined;
  return currentPendingGroups(saved, repo.groups, repo.rejected);
}

/** A JSON run keeps the team-file notes from the start, so a later error shows them. */
async function openRepoNoted(input: CommandInput): Promise<RepoContext> {
  const repo = await openRepo(input.io);
  if (input.json) {
    input.collected.push(...repo.notes);
  }
  return repo;
}

/** Prints an error line on stderr, then the team-file notes, and gives exit code 2. */
function failed(
  input: CommandInput,
  repo: RepoContext,
  code: ErrorCode,
  line: string,
): number {
  if (input.json) {
    return failWithJson(input, { code, message: line }, input.collected);
  }
  writeLines(input.io, [line, ...repo.notes]);
  return FAILED_EXIT_CODE;
}

/** `tulis variants`: lists the suggested word pairs with their evidence. */
export async function runVariantsCommand(input: CommandInput): Promise<number> {
  const { io } = input;
  const repo = await openRepoNoted(input);
  const saved = await readCurrent(repo);
  if (input.json) {
    printJson(input, input.collected, variantsListFields(saved));
    return 0;
  }
  if (saved === undefined) {
    io.stdout.write(`${variantsNotLookedMessage()}\n`);
  } else if (saved.groups.length === 0) {
    io.stdout.write(`${variantsNoneMessage()}\n`);
  } else {
    const style = styleFor(io.stdout, io.env);
    printLines(io, variantsListLines(saved.groups, saved.overLimit, style));
  }
  writeLines(io, repo.notes);
  return 0;
}

/** Finds the pair for an ID, or prints why not and gives exit code 2. */
async function findPair(
  input: CommandInput,
  repo: RepoContext,
  id: string,
): Promise<PendingGroup | number> {
  const current = await readCurrent(repo);
  if (current === undefined) {
    return failed(
      input,
      repo,
      "no-suggestions-yet",
      variantsNotLookedMessage(),
    );
  }
  const group = current.groups.find((candidate) => candidate.id === id);
  return (
    group ?? failed(input, repo, "unknown-pair", variantsUnknownIdMessage(id))
  );
}

/** `tulis variants accept <id>`: writes the pair to variants.yaml as a word group. */
export async function runVariantsAcceptCommand(
  input: CommandInput,
  id: string,
): Promise<number> {
  const { io } = input;
  const repo = await openRepoNoted(input);
  const found = await findPair(input, repo, id);
  if (typeof found === "number") return found;

  const confirmed = toConfirmedGroup(found);
  const switchedOff = seedGroupsSwitchedOff(repo.seeds, repo.team, confirmed);
  const outcome: TeamFileEditOutcome = await addConfirmedGroup(
    repo.root,
    confirmed,
  );
  if (outcome.status === "already-present") {
    const line = variantsIdTakenMessage(found.id);
    return failed(input, repo, "id-taken", line);
  }
  if (outcome.status === "refused") {
    const line = variantsRefusedMessage(outcome.reason);
    return failed(input, repo, "not-saved", line);
  }
  if (input.json) {
    const fields = variantsAcceptedFields(found, confirmed, switchedOff);
    printJson(input, input.collected, fields);
  } else {
    const style = styleFor(io.stdout, io.env);
    printLines(io, variantsAcceptedLines(found, switchedOff, style));
    writeLines(io, repo.notes);
  }
  await recordUsage(input, repo, { kind: "pair-accepted" });
  return 0;
}

/** `tulis variants reject <id>`: adds the pair to the rejected list in variants.yaml. */
export async function runVariantsRejectCommand(
  input: CommandInput,
  id: string,
): Promise<number> {
  const { io } = input;
  const repo = await openRepoNoted(input);
  const found = await findPair(input, repo, id);
  if (typeof found === "number") return found;

  const outcome = await addRejectedGroup(repo.root, found.words);
  if (outcome.status === "refused") {
    const line = variantsRefusedMessage(outcome.reason);
    return failed(input, repo, "not-saved", line);
  }
  const already = outcome.status === "already-present";
  if (input.json) {
    const fields = variantsRejectedFields(found, already);
    printJson(input, input.collected, fields);
  } else {
    const lines = already
      ? [variantsAlreadyRejectedMessage(found.words)]
      : variantsRejectedLines(found, styleFor(io.stdout, io.env));
    printLines(io, lines);
    writeLines(io, repo.notes);
  }
  if (outcome.status === "written") {
    await recordUsage(input, repo, { kind: "pair-rejected" });
  }
  return 0;
}
