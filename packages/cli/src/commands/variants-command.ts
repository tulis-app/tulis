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

const FAILED_EXIT_CODE = 2;

/** The saved list, filtered against today's word groups; undefined when `tulis index` has not saved one. */
export async function readCurrent(
  repo: RepoContext,
): Promise<PendingGroups | undefined> {
  const location = await findCacheLocation(repo.runner);
  const saved = await readSavedPendingGroups(location);
  if (saved === undefined) return undefined;
  return currentPendingGroups(saved, repo.groups, repo.rejected);
}

/** Prints an error line on stderr, then the team-file notes, and gives exit code 2. */
function failed(input: CommandInput, repo: RepoContext, line: string): number {
  writeLines(input.io, [line, ...repo.notes]);
  return FAILED_EXIT_CODE;
}

/** `tulis variants`: lists the suggested word pairs with their evidence. */
export async function runVariantsCommand(input: CommandInput): Promise<number> {
  const { io } = input;
  const repo = await openRepo(io);
  const saved = await readCurrent(repo);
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
    return failed(input, repo, variantsNotLookedMessage());
  }
  const group = current.groups.find((candidate) => candidate.id === id);
  return group ?? failed(input, repo, variantsUnknownIdMessage(id));
}

/** `tulis variants accept <id>`: writes the pair to variants.yaml as a word group. */
export async function runVariantsAcceptCommand(
  input: CommandInput,
  id: string,
): Promise<number> {
  const { io } = input;
  const repo = await openRepo(io);
  const found = await findPair(input, repo, id);
  if (typeof found === "number") return found;

  const confirmed = toConfirmedGroup(found);
  const switchedOff = seedGroupsSwitchedOff(repo.seeds, repo.team, confirmed);
  const outcome: TeamFileEditOutcome = await addConfirmedGroup(
    repo.root,
    confirmed,
  );
  if (outcome.status === "already-present") {
    return failed(input, repo, variantsIdTakenMessage(found.id));
  }
  if (outcome.status === "refused") {
    return failed(input, repo, variantsRefusedMessage(outcome.reason));
  }
  const style = styleFor(io.stdout, io.env);
  printLines(io, variantsAcceptedLines(found, switchedOff, style));
  writeLines(io, repo.notes);
  await recordUsage(input, repo, { kind: "pair-accepted" });
  return 0;
}

/** `tulis variants reject <id>`: adds the pair to the rejected list in variants.yaml. */
export async function runVariantsRejectCommand(
  input: CommandInput,
  id: string,
): Promise<number> {
  const { io } = input;
  const repo = await openRepo(io);
  const found = await findPair(input, repo, id);
  if (typeof found === "number") return found;

  const outcome = await addRejectedGroup(repo.root, found.words);
  if (outcome.status === "refused") {
    return failed(input, repo, variantsRefusedMessage(outcome.reason));
  }
  const lines =
    outcome.status === "already-present"
      ? [variantsAlreadyRejectedMessage(found.words)]
      : variantsRejectedLines(found, styleFor(io.stdout, io.env));
  printLines(io, lines);
  writeLines(io, repo.notes);
  if (outcome.status === "written") {
    await recordUsage(input, repo, { kind: "pair-rejected" });
  }
  return 0;
}
