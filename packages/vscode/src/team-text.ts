// The words Tulis shows a writer about dismissing flags and about word pairs.
// None of them hold text from a page or a repo, apart from what the panel lists,
// which it shows as plain text, and a folder's name in the log line. The
// built-in groups come with Tulis.
import { folderName } from "./log-text.js";
import { counted, isNameable, mistakeIn } from "./validate-text.js";
import type {
  AnswerOutcome,
  BuiltInGroup,
  ChooseBranchOutcome,
  ChooseTermOutcome,
  DismissOutcome,
  WordPair,
} from "./worker/team-messages.js";
import type { Failed } from "./worker/messages.js";

export const DISMISS_BUTTON = "Dismiss";
export const CHOOSE_TERM_BUTTON = "Choose a term";
export const TERM_GROUP_QUESTION = "Choose a term: which words?";
export const TERM_QUESTION = "Which one should your docs use?";
export const CHOSEN_MARK = " \u00b7 your team's choice";
export const LET_TULIS_COUNT = "Let Tulis count";
export const LET_TULIS_COUNT_ABOUT = "stop using a fixed term";
export const NO_GROUPS_MESSAGE = "No word groups found in your docs yet.";
export const SAME_TERM_MESSAGE = "That is already your team's term.";
export const PAIR_QUESTION_HEADING = "Same meaning in your docs?";
export const PAIR_ANSWERS = { yes: "Yes", no: "No", later: "Not now" };

export function pairListHeading(pairs: number): string {
  return `Suggested word pairs (${pairs.toLocaleString("en-US")})`;
}

export function pairWords([first, second]: WordPair["words"]): string {
  return `${first}, ${second}`;
}

/** What Tulis saw of a pair, such as "3 sentences, 10 pages, 6 edits". */
export function pairAbout({ sentences, edits }: WordPair): string {
  const parts: string[] = [];
  if (sentences !== undefined) {
    parts.push(
      counted(sentences.count, "sentence"),
      counted(sentences.docs, "page"),
    );
  }
  if (edits !== undefined) parts.push(counted(edits, "edit"));
  return parts.join(", ");
}

export function pairExample(sentence: string): string {
  return `"${sentence}"`;
}

/**
 * `hidden` is how many flags left the page. Kept short, because VS Code cuts a
 * notice to one line.
 */
export function dismissedMessage(
  hidden: number,
  total: number,
  hiddenFrom: number,
): string {
  const done =
    hidden === 0 ? "Dismissed" : `Dismissed ${counted(hidden, "flag")}`;
  const effect =
    total >= hiddenFrom
      ? ", now hidden"
      : ` (team: ${total.toLocaleString("en-US")} of ${hiddenFrom.toLocaleString("en-US")})`;
  return `${done}${effect}. Commit .tulis/decisions to share.`;
}

function failedSave({
  problem,
  file,
  line,
}: Pick<Failed, "problem" | "file" | "line">): string {
  switch (problem) {
    case "team-file":
      if (file !== undefined) return `Not saved: ${mistakeIn(file, line)}`;
      return 'Not saved: a file in .tulis needs fixing. Run "tulis index" in a terminal to see what\'s wrong.';
    case "not-a-repo":
      return "Not saved: this folder isn't a git repo.";
    case "folder-gone":
      return "Not saved: this folder was moved or deleted.";
    case "no-git":
      return "Not saved: Tulis needs Git 2.25 or later and couldn't use one.";
    case "no-prod-branch":
    case "no-branches":
    case "other":
      return "Not saved: something went wrong. See the Tulis log.";
  }
}

export function dismissProblem(
  outcome:
    Exclude<DismissOutcome, { kind: "saved" }> | { readonly kind: "unsure" },
): string {
  switch (outcome.kind) {
    case "no-writer-name":
      return 'Not saved: your git user name isn\'t set. Run git config --global user.name "Your Name".';
    case "team-choice":
      return "Not dismissed: your team chose this term.";
    case "refused":
      return "Not saved: can't change your file in .tulis/decisions. Check it for mistakes.";
    case "unsure":
      return "Couldn't tell if this was saved. Check .tulis/decisions.";
    case "failed":
      return failedSave(outcome);
  }
}

export function answerProblem(
  outcome:
    Exclude<AnswerOutcome, { kind: "saved" }> | { readonly kind: "unsure" },
): string {
  switch (outcome.kind) {
    case "gone":
      return "Not saved: this word pair is no longer suggested.";
    case "id-taken":
      return "Not saved: .tulis/variants.yaml already has a group with this ID. Rename or remove it first.";
    case "refused":
      return "Not saved: can't change .tulis/variants.yaml. Check it for mistakes.";
    case "unsure":
      return "Couldn't tell if this was saved. Check .tulis/variants.yaml.";
    case "failed":
      return failedSave(outcome);
  }
}

export function chooseProblem(
  outcome:
    | Exclude<ChooseBranchOutcome, { kind: "saved" }>
    | { readonly kind: "unsure" },
): string {
  switch (outcome.kind) {
    case "refused":
      return "Not saved: couldn't change .tulis/config.yaml.";
    case "unsure":
      return "Couldn't tell if this was saved. Check .tulis/config.yaml.";
    case "failed":
      // The branch that was picked no longer resolves.
      return outcome.problem === "no-prod-branch"
        ? "Not saved: that branch no longer exists."
        : failedSave(outcome);
  }
}

export function branchSaved(branch: string): string {
  const named = isNameable(branch) ? ` to ${branch}` : "";
  return `Main branch set${named}. Commit .tulis/config.yaml to share.`;
}

/** After a row's counts. `word` is already safe to show in a row. */
export function chosenNote(word: string): string {
  return ` \u00b7 chosen: ${word}`;
}

export function usedInDocs(docs: number): string {
  return `used in ${counted(docs, "doc")}`;
}

export function termSaved(word: string | undefined): string {
  const done =
    word === undefined ? "Tulis counts these words again" : "Term saved";
  return `${done}. Commit .tulis/variants.yaml to share.`;
}

export function termProblem(
  outcome:
    | Exclude<ChooseTermOutcome, { kind: "saved" | "unchanged" }>
    | { readonly kind: "unsure" },
): string {
  switch (outcome.kind) {
    case "refused":
      return "Not saved: couldn't change .tulis/variants.yaml.";
    case "unsure":
      return "Couldn't tell if this was saved. Check .tulis/variants.yaml.";
    case "failed":
      return failedSave(outcome);
  }
}

/** The log line for word groups that could not be listed. */
export function termsFailedLine(
  folder: string,
  errorName: string | undefined,
): string {
  const name = errorName === undefined ? "" : ` (${errorName})`;
  return `${folderName(folder)}: couldn't list the word groups${name}.`;
}

/** Sums up the answers saved in one go; at least one of the two is over 0. */
export function answersSummary(
  added: number,
  rejected: number,
  switchedOff: readonly BuiltInGroup[],
): string {
  const parts: string[] = [];
  if (added > 0) parts.push(`${counted(added, "word pair")} added`);
  if (rejected > 0) {
    const count =
      added > 0
        ? rejected.toLocaleString("en-US")
        : counted(rejected, "word pair");
    parts.push(`${count} rejected`);
  }
  const sentences = [`${parts.join(", ")}.`];
  for (const { id, words } of switchedOff) {
    sentences.push(
      `This switches off the built-in group "${id}" (${words.join(", ")}).`,
    );
  }
  sentences.push("Commit .tulis/variants.yaml to share.");
  if (added > 0) sentences.push("Reading your docs again.");
  return sentences.join(" ");
}

/** The log line for a save that failed. It never holds a message or a path. */
export function saveFailedLine(
  folder: string,
  what: "a dismissal" | "a word pair answer" | "the main branch" | "a term",
  errorName: string | undefined,
): string {
  const name = errorName === undefined ? "" : ` (${errorName})`;
  return `${folderName(folder)}: couldn't save ${what}${name}.`;
}
