// What happens when the writer chooses the team's term for a group of words:
// from a flag, or from the command, which lists the groups first.
import {
  window,
  workspace,
  type LogOutputChannel,
  type QuickPickItem,
  type TextDocument,
} from "vscode";
import { pickFolder } from "./cache-commands.js";
import type { Stopped, TermToChoose, Unsure } from "./engine-host.js";
import { FAILED, folderNameAt, tellFailure } from "./failure-notice.js";
import { tell, tellAboutFile } from "./notices.js";
import {
  CHOSEN_MARK,
  LET_TULIS_COUNT,
  LET_TULIS_COUNT_ABOUT,
  NO_GROUPS_MESSAGE,
  SAME_TERM_MESSAGE,
  TERM_GROUP_QUESTION,
  TERM_QUESTION,
  chosenNote,
  termProblem,
  termSaved,
  termsFailedLine,
  usedInDocs,
} from "./team-text.js";
import { branchLabel, docCount, failedMessage } from "./validate-text.js";
import type { PageFlag } from "./worker/messages.js";
import type {
  ChooseTermOutcome,
  TermGroup,
  TermsOutcome,
} from "./worker/team-messages.js";

export interface TermChooserOptions {
  /** Undefined when Tulis was closed before it could be asked for. */
  readonly list: (
    folder: string,
    group?: string,
  ) => Promise<TermsOutcome | Stopped | undefined>;
  readonly save: (
    wanted: TermToChoose,
  ) => Promise<ChooseTermOutcome | Stopped | Unsure | undefined>;
  /** Learns the folder again, and checks its open pages again. */
  readonly relearn: (folder: string) => void;
  readonly chooseBranch: (
    folder: string,
    page: TextDocument | undefined,
  ) => unknown;
  readonly log: Pick<LogOutputChannel, "warn" | "show">;
}

export interface TermChooser {
  /** Asks which group, then which word. Never rejects. */
  readonly fromCommand: () => Promise<void>;
  /** Asks which word of the flag's group. Never rejects. */
  readonly fromFlag: (page: TextDocument, flag: PageFlag) => Promise<void>;
}

interface GroupItem extends QuickPickItem {
  readonly group: TermGroup;
}

interface WordItem extends QuickPickItem {
  /** Undefined lets Tulis count again. */
  readonly word: string | undefined;
}

// Words are repo text, so a row shows each one made harmless.
function groupItem(group: TermGroup): GroupItem {
  const { words, chosen } = group;
  const counts = words.map(({ docs }) => docCount(docs)).join(", ");
  return {
    label: words.map(({ word }) => branchLabel(word)).join(", "),
    description:
      chosen === undefined
        ? counts
        : `${counts}${chosenNote(branchLabel(chosen))}`,
    group,
  };
}

function wordItems({ words, chosen }: TermGroup): WordItem[] {
  const items: WordItem[] = words.map(({ word, docs }) => ({
    label: branchLabel(word),
    description: `${usedInDocs(docs)}${word === chosen ? CHOSEN_MARK : ""}`,
    word,
  }));
  if (chosen !== undefined) {
    items.push({
      label: LET_TULIS_COUNT,
      description: LET_TULIS_COUNT_ABOUT,
      word: undefined,
    });
  }
  return items;
}

export function createTermChooser(options: TermChooserOptions): TermChooser {
  /** One choice at a time, however often it is asked for. */
  let choosing = false;

  /** The groups asked for; undefined when there is nothing to choose from. */
  async function listed(
    folder: string,
    group?: string,
  ): Promise<readonly TermGroup[] | undefined> {
    const outcome = await options.list(folder, group).catch(() => FAILED);
    // Stopping has its own message, shown when it happened.
    if (outcome === undefined || outcome.kind === "stopped") return undefined;
    if (outcome.kind === "failed") {
      if (outcome.problem === "other") {
        options.log.warn(
          termsFailedLine(folderNameAt(folder), outcome.errorName),
        );
      }
      tellFailure(failedMessage(outcome), outcome, {
        log: options.log,
        chooseBranch: () =>
          options.chooseBranch(folder, window.activeTextEditor?.document),
      });
      return undefined;
    }
    if (outcome.groups.length === 0) {
      tell(NO_GROUPS_MESSAGE);
      return undefined;
    }
    return outcome.groups;
  }

  async function chooseWord(folder: string, group: TermGroup): Promise<void> {
    const picked = await window.showQuickPick(wordItems(group), {
      title: TERM_QUESTION,
    });
    if (picked === undefined) return;
    const { word } = picked;
    if (word !== undefined && word === group.chosen) {
      tell(SAME_TERM_MESSAGE);
      return;
    }
    const outcome = await options
      .save({ folder, group: group.id, word })
      .catch(() => FAILED);
    if (outcome === undefined || outcome.kind === "stopped") return;
    if (outcome.kind === "unchanged") {
      tell(SAME_TERM_MESSAGE);
    } else if (outcome.kind === "saved") {
      tell(termSaved(word));
      options.relearn(folder);
    } else {
      tellAboutFile(termProblem(outcome), outcome);
    }
  }

  async function once(work: () => Promise<void>): Promise<void> {
    if (choosing) return;
    choosing = true;
    try {
      await work();
    } catch {
      // Nothing is shown: an error could hold words from the repo.
    } finally {
      choosing = false;
    }
  }

  return {
    fromCommand: () =>
      once(async () => {
        const folder = await pickFolder();
        if (folder === undefined) return;
        const groups = await listed(folder);
        if (groups === undefined) return;
        const picked = await window.showQuickPick(groups.map(groupItem), {
          title: TERM_GROUP_QUESTION,
        });
        if (picked !== undefined) await chooseWord(folder, picked.group);
      }),
    fromFlag: (page, { term }) =>
      once(async () => {
        const folder = workspace.getWorkspaceFolder(page.uri)?.uri.fsPath;
        if (folder === undefined || term === undefined) return;
        const [group] = (await listed(folder, term)) ?? [];
        if (group !== undefined) await chooseWord(folder, group);
      }),
  };
}
