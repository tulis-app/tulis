// Lists the word groups a team can choose a term for, and saves the choice.
// Runs in the worker.
import { buildIndex, listTermChoices, setPreferredTerm } from "@tulis/pena";
import { SAVES_KEY, type FolderTurns } from "./folder-turns.js";
import type { WorkerSetup } from "./messages.js";
import { failed, failureFor, failureIn, openFolder } from "./open-folder.js";
import {
  MAX_GROUP_WORDS,
  MAX_TERM_GROUPS,
  type ChooseTermOutcome,
  type ChooseTermRequest,
  type TermsOutcome,
  type TermsRequest,
} from "./team-messages.js";

type Wanted = Pick<TermsRequest, "folder" | "group">;
type Choice = Pick<ChooseTermRequest, "folder" | "group" | "word">;

export interface TermChooser {
  /** Never rejects. */
  list(request: Wanted): Promise<TermsOutcome>;
  /** Never rejects. */
  choose(request: Choice): Promise<ChooseTermOutcome>;
}

/** Never rejects. */
async function listOnce(
  setup: WorkerSetup,
  { folder, group }: Wanted,
): Promise<TermsOutcome> {
  try {
    const opened = await openFolder(setup, folder);
    if (opened === undefined) {
      return failed("not-a-repo");
    }
    const { runner, config, groups } = opened.repo;
    const index = await buildIndex({ runner, config, groups });
    const found = await listTermChoices({
      runner,
      groups,
      index,
      config,
      ...(group === undefined ? {} : { only: group }),
    });
    return {
      kind: "terms",
      groups: found
        .filter(({ words }) => words.length <= MAX_GROUP_WORDS)
        .slice(0, MAX_TERM_GROUPS),
    };
  } catch (error) {
    return failureIn(setup, folder, error);
  }
}

/** Never rejects. */
async function chooseOnce(
  setup: WorkerSetup,
  { folder, group, word }: Choice,
): Promise<ChooseTermOutcome> {
  try {
    const opened = await openFolder(setup, folder);
    if (opened === undefined) {
      return failed("not-a-repo");
    }
    const outcome = await setPreferredTerm(opened.repo.root, group, word);
    // No reason is sent: it can hold text from the repo.
    switch (outcome.status) {
      case "written":
        return { kind: "saved" };
      case "already-present":
        return { kind: "unchanged" };
      case "refused":
        return { kind: "refused" };
    }
  } catch (error) {
    return failureFor(error);
  }
}

export function createTermChooser(
  setup: WorkerSetup,
  saves: FolderTurns,
  turns: FolderTurns,
): TermChooser {
  return {
    list: (request) =>
      turns.run(request.folder, () => listOnce(setup, request)),
    choose: (request) => saves.run(SAVES_KEY, () => chooseOnce(setup, request)),
  };
}
