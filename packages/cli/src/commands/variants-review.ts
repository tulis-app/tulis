import {
  addConfirmedGroup,
  addRejectedGroup,
  seedGroupsSwitchedOff,
  toConfirmedGroup,
  type PendingGroup,
  type TeamVariants,
} from "@tulis/pena";
import { recordUsage } from "../record-usage.js";
import { openRepo } from "../repo-context.js";
import {
  variantsAddedLines,
  variantsAlreadyRejectedMessage,
  variantsIdTakenMessage,
  variantsNoneMessage,
  variantsNotLookedMessage,
  variantsRefusedMessage,
  variantsReviewLaterMessage,
  variantsReviewNeedsTerminalMessage,
  variantsReviewPairLines,
  variantsReviewQuestion,
  variantsReviewRejectedMessage,
  variantsReviewRepeatMessage,
  variantsReviewSummaryLines,
} from "../variants-messages.js";
import { styleFor } from "../style.js";
import { printLines, writeLines, type CommandInput } from "./command-input.js";
import { readCurrent } from "./variants-command.js";

const FAILED_EXIT_CODE = 2;

type Answer = "yes" | "no" | "later" | "stop" | "unclear";

/** The typed line compared with the fixed answers only; it is never printed. */
function toAnswer(typed: string | undefined): Answer {
  if (typed === undefined) return "stop";
  const text = typed.trim().toLowerCase();
  if (text === "y" || text === "yes") return "yes";
  if (text === "n" || text === "no") return "no";
  if (text === "") return "later";
  if (text === "q" || text === "quit") return "stop";
  return "unclear";
}

/** `tulis variants review`: asks about each suggested pair, writing each answer at once. */
export async function runVariantsReviewCommand(
  input: CommandInput,
): Promise<number> {
  const { io } = input;
  const prompt = io.prompt;
  try {
    if (prompt?.interactive !== true) {
      writeLines(io, [variantsReviewNeedsTerminalMessage()]);
      return FAILED_EXIT_CODE;
    }
    return await review(input, prompt);
  } finally {
    prompt?.close();
  }
}

async function review(
  input: CommandInput,
  prompt: NonNullable<CommandInput["io"]["prompt"]>,
): Promise<number> {
  const { io } = input;
  const repo = await openRepo(io);
  const current = await readCurrent(repo);
  if (current === undefined) {
    io.stdout.write(`${variantsNotLookedMessage()}\n`);
    writeLines(io, repo.notes);
    return 0;
  }
  const pairs = current.groups;
  if (pairs.length === 0) {
    io.stdout.write(`${variantsNoneMessage()}\n`);
    writeLines(io, repo.notes);
    return 0;
  }

  const say = (lines: readonly string[]): void => {
    printLines(io, lines);
  };
  const style = styleFor(io.stdout, io.env);
  // Earlier answers count when the next accept works out which shipped groups it switches off.
  let team: TeamVariants = repo.team;
  let added = 0;
  let rejected = 0;
  let stopped = false;
  let refused = false;

  for (const [index, group] of pairs.entries()) {
    if (index > 0) say([""]);
    say(variantsReviewPairLines(group, index + 1, pairs.length, style));

    let answer: Answer = "unclear";
    while (answer === "unclear") {
      answer = toAnswer(await prompt.ask(variantsReviewQuestion()));
      if (answer === "unclear") say([variantsReviewRepeatMessage()]);
    }

    if (answer === "stop") {
      stopped = true;
    } else if (answer === "later") {
      say([variantsReviewLaterMessage()]);
    } else if (answer === "yes") {
      const outcome = await accept(group);
      if (outcome === "added") added += 1;
      else if (outcome === "refused") refused = true;
    } else {
      const outcome = await reject(group);
      if (outcome !== "refused") rejected += 1;
      else refused = true;
    }
    if (stopped || refused) break;
  }

  say([""]);
  say(
    variantsReviewSummaryLines({
      added,
      rejected,
      left: pairs.length - added - rejected,
    }),
  );
  writeLines(io, repo.notes);
  return refused ? FAILED_EXIT_CODE : 0;

  async function accept(
    group: PendingGroup,
  ): Promise<"added" | "present" | "refused"> {
    const confirmed = toConfirmedGroup(group);
    const switchedOff = seedGroupsSwitchedOff(repo.seeds, team, confirmed);
    const outcome = await addConfirmedGroup(repo.root, confirmed);
    if (outcome.status === "refused") {
      writeLines(io, [variantsRefusedMessage(outcome.reason)]);
      return "refused";
    }
    if (outcome.status === "already-present") {
      say([`  ${variantsIdTakenMessage(group.id)}`]);
      return "present";
    }
    team = {
      ...team,
      groups: [...team.groups, { ...confirmed, source: "discovered" }],
    };
    say(variantsAddedLines(switchedOff));
    await recordUsage(input, repo, { kind: "pair-accepted" });
    return "added";
  }

  async function reject(
    group: PendingGroup,
  ): Promise<"rejected" | "present" | "refused"> {
    const outcome = await addRejectedGroup(repo.root, group.words);
    if (outcome.status === "refused") {
      writeLines(io, [variantsRefusedMessage(outcome.reason)]);
      return "refused";
    }
    if (outcome.status === "already-present") {
      say([`  ${variantsAlreadyRejectedMessage(group.words)}`]);
      return "present";
    }
    say([variantsReviewRejectedMessage()]);
    await recordUsage(input, repo, { kind: "pair-rejected" });
    return "rejected";
  }
}
