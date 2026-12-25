// Saves the writer's answer about a word pair for the team. Runs in the worker.
import {
  addConfirmedGroup,
  addRejectedGroup,
  findCacheLocation,
  localDay,
  recordStats,
  seedGroupsSwitchedOff,
  toConfirmedGroup,
  type VariantGroup,
} from "@tulis/pena";
import { SAVES_KEY, type FolderTurns } from "./folder-turns.js";
import type { WorkerSetup } from "./messages.js";
import {
  failed,
  failureFor,
  openFolder,
  type OpenedRepo,
} from "./open-folder.js";
import {
  MAX_SWITCHED_OFF,
  type AnswerOutcome,
  type AnswerRequest,
  type BuiltInGroup,
} from "./team-messages.js";
import { readWaitingPairs, shownWords } from "./waiting-pairs.js";

type Given = Pick<AnswerRequest, "folder" | "pair" | "words" | "answer">;

export interface PairAnswerer {
  /** Never rejects. */
  answer(request: Given): Promise<AnswerOutcome>;
}

interface Saved {
  readonly outcome: AnswerOutcome;
  /** Set only when the team's file was changed. */
  readonly written?: OpenedRepo;
}

function toBuiltIn(group: VariantGroup): BuiltInGroup {
  return {
    id: group.id,
    words: group.kind === "synonym" ? group.variants : [group.noun, group.verb],
  };
}

async function saveOnce(
  setup: WorkerSetup,
  { folder, pair, words, answer }: Given,
): Promise<Saved> {
  try {
    const opened = await openFolder(setup, folder);
    if (opened === undefined) {
      return { outcome: failed("not-a-repo") };
    }
    const { repo, seeds, team } = opened;
    const group = (await readWaitingPairs(opened)).find(
      ({ id }) => id === pair,
    );
    const shown = group === undefined ? undefined : shownWords(group);
    if (
      group === undefined ||
      shown?.[0] !== words[0] ||
      shown[1] !== words[1]
    ) {
      return { outcome: { kind: "gone" } };
    }

    if (answer === "no") {
      const { status } = await addRejectedGroup(repo.root, group.words);
      if (status === "refused") return { outcome: { kind: "refused" } };
      const outcome: AnswerOutcome = { kind: "saved", switchedOff: [] };
      return status === "written" ? { outcome, written: opened } : { outcome };
    }

    const confirmed = toConfirmedGroup(group);
    // Worked out first: afterwards the team's file already holds the group.
    const switchedOff = seedGroupsSwitchedOff(seeds, team, confirmed)
      .slice(0, MAX_SWITCHED_OFF)
      .map(toBuiltIn);
    const { status } = await addConfirmedGroup(repo.root, confirmed);
    if (status === "already-present") return { outcome: { kind: "id-taken" } };
    if (status === "refused") return { outcome: { kind: "refused" } };
    return { outcome: { kind: "saved", switchedOff }, written: opened };
  } catch (error) {
    return { outcome: failureFor(error) };
  }
}

/** Never rejects: a problem with the stats must change nothing else. */
async function countAnswer(
  { repo, seeds }: OpenedRepo,
  answer: Given["answer"],
): Promise<void> {
  try {
    await recordStats({
      location: await findCacheLocation(repo.runner),
      seeds,
      day: localDay(new Date()),
      event: { kind: answer === "yes" ? "pair-accepted" : "pair-rejected" },
    });
  } catch {
    // Stats are a side note.
  }
}

export function createPairAnswerer(
  setup: WorkerSetup,
  saves: FolderTurns,
  turns: FolderTurns,
): PairAnswerer {
  return {
    async answer(request) {
      const { outcome, written } = await saves.run(SAVES_KEY, () =>
        saveOnce(setup, request),
      );
      if (written !== undefined) {
        // In the folder's turn, like other counts; the answer does not wait.
        void turns.run(request.folder, () =>
          countAnswer(written, request.answer),
        );
      }
      return outcome;
    },
  };
}
