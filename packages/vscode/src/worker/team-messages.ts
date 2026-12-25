// The messages about what a writer decides for the team: dismissing a kind of
// flag, and saying whether two words mean the same. Nothing is imported here
// but the message checks, because the file VS Code loads first uses it too.
import {
  isCount,
  isPath,
  isShown,
  parseFailed,
  parseList,
  type Failed,
} from "./message-parts.js";

/** Asks for one dismissal of a check to be recorded for this writer. */
export interface DismissRequest {
  readonly kind: "dismiss";
  readonly id: number;
  /** The absolute path of the open folder that holds the page. */
  readonly folder: string;
  /** A check's ID, as the flag gave it. */
  readonly check: string;
}

export type DismissOutcome =
  | {
      readonly kind: "saved";
      /** The whole team's dismissals of this check, this one included. */
      readonly total: number;
      /** The total from which Tulis hides the check's flags. */
      readonly hiddenFrom: number;
    }
  /** The team has chosen the term since the page was checked. Nothing was saved. */
  | { readonly kind: "team-choice" }
  /** Git has no user name to name the writer's file after. Nothing was saved. */
  | { readonly kind: "no-writer-name" }
  /** The writer's file can't be changed. Nothing was saved. */
  | { readonly kind: "refused" }
  | Failed;

export interface DismissReply {
  readonly kind: "dismiss-reply";
  readonly id: number;
  readonly outcome: DismissOutcome;
}

/** Two words that Tulis suspects mean the same in this repo's docs. */
export interface WordPair {
  readonly id: string;
  /** Both words, ready to show. */
  readonly words: readonly [string, string];
  /** Sentence patterns that differ only by the two words. */
  readonly sentences:
    | {
        readonly count: number;
        readonly docs: number;
        /** The same sentence with each word, ready to show. */
        readonly example: readonly [string, string] | undefined;
      }
    | undefined;
  /** How many past edits swapped one word for the other. */
  readonly edits: number | undefined;
}

/** Asks for the word pairs that wait for an answer. */
export interface PairsRequest {
  readonly kind: "pairs";
  readonly id: number;
  readonly folder: string;
  /** The open page to look for the words in, saved or not. */
  readonly page: { readonly file: string; readonly text: string } | undefined;
}

export type PairsOutcome =
  | {
      readonly kind: "found";
      /** The best supported first. */
      readonly pairs: readonly WordPair[];
      /** The places in `pairs` of those the page uses a word of, in order. */
      readonly onPage: readonly number[];
    }
  | Failed;

export interface PairsReply {
  readonly kind: "pairs-reply";
  readonly id: number;
  readonly outcome: PairsOutcome;
}

/** Asks for the writer's answer about one pair to be saved for the team. */
export interface AnswerRequest {
  readonly kind: "answer";
  readonly id: number;
  readonly folder: string;
  readonly pair: string;
  /** The words the writer saw, in case the ID now stands for another pair. */
  readonly words: readonly [string, string];
  readonly answer: "yes" | "no";
}

/** A built-in word group. */
export interface BuiltInGroup {
  readonly id: string;
  readonly words: readonly string[];
}

export type AnswerOutcome =
  | {
      readonly kind: "saved";
      /** Built-in groups that a "yes" stops Tulis from checking. */
      readonly switchedOff: readonly BuiltInGroup[];
    }
  /** The pair no longer waits for an answer. Nothing was saved. */
  | { readonly kind: "gone" }
  /** The team's file has another group with this ID. Nothing was saved. */
  | { readonly kind: "id-taken" }
  /** The team's file can't be changed. Nothing was saved. */
  | { readonly kind: "refused" }
  | Failed;

export interface AnswerReply {
  readonly kind: "answer-reply";
  readonly id: number;
  readonly outcome: AnswerOutcome;
}

export type TeamRequest = DismissRequest | PairsRequest | AnswerRequest;
export type TeamReply = DismissReply | PairsReply | AnswerReply;

/** The most word pairs one reply may hold. */
export const MAX_PAIRS = 500;
/** The most built-in groups one answer may switch off. */
export const MAX_SWITCHED_OFF = 20;

const MAX_GROUP_WORDS = 40;
const MAX_CHECK_LENGTH = 128;
const MAX_ID_LENGTH = 64;
const ID = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

function isId(value: unknown): value is string {
  return (
    typeof value === "string" && value.length <= MAX_ID_LENGTH && ID.test(value)
  );
}

/** True for the ID of a check, such as "term.sign-in". */
export function isCheck(value: unknown): value is string {
  if (typeof value !== "string" || value.length > MAX_CHECK_LENGTH) {
    return false;
  }
  const parts = value.split(".");
  return (
    parts.length >= 2 &&
    parts.length <= 4 &&
    parts.every((part) => ID.test(part))
  );
}

function parseTwo(value: unknown): readonly [string, string] | undefined {
  if (!Array.isArray(value) || value.length !== 2) {
    return undefined;
  }
  const [first, second] = value as readonly unknown[];
  return isShown(first) && isShown(second) && first !== "" && second !== ""
    ? [first, second]
    : undefined;
}

function parsePage(value: unknown): PairsRequest["page"] {
  if (
    typeof value !== "object" ||
    value === null ||
    !("file" in value) ||
    !("text" in value)
  ) {
    return undefined;
  }
  const { file, text } = value;
  return isPath(file) && typeof text === "string" ? { file, text } : undefined;
}

/** Undefined for a request of another kind too. */
export function parseTeamRequest(value: object): TeamRequest | undefined {
  if (!("kind" in value) || !("id" in value) || !("folder" in value)) {
    return undefined;
  }
  const { kind, id, folder } = value;
  if (!isCount(id) || !isPath(folder)) {
    return undefined;
  }
  if (kind === "dismiss") {
    return "check" in value && isCheck(value.check)
      ? { kind, id, folder, check: value.check }
      : undefined;
  }
  if (kind === "pairs") {
    const given = "page" in value ? value.page : undefined;
    const page = parsePage(given);
    return given !== undefined && page === undefined
      ? undefined
      : { kind, id, folder, page };
  }
  if (
    kind !== "answer" ||
    !("pair" in value) ||
    !("words" in value) ||
    !("answer" in value)
  ) {
    return undefined;
  }
  const { pair, answer } = value;
  const words = parseTwo(value.words);
  if (!isId(pair) || words === undefined) {
    return undefined;
  }
  return answer === "yes" || answer === "no"
    ? { kind, id, folder, pair, words, answer }
    : undefined;
}

function parseDismissOutcome(value: object): DismissOutcome | undefined {
  if (!("kind" in value)) {
    return undefined;
  }
  const { kind } = value;
  switch (kind) {
    case "saved": {
      if (!("total" in value) || !("hiddenFrom" in value)) {
        return undefined;
      }
      const { total, hiddenFrom } = value;
      return isCount(total) && isCount(hiddenFrom)
        ? { kind, total, hiddenFrom }
        : undefined;
    }
    case "team-choice":
    case "no-writer-name":
    case "refused":
      return { kind };
    case "failed":
      return parseFailed(value);
    default:
      return undefined;
  }
}

function parseSentences(
  value: unknown,
): NonNullable<WordPair["sentences"]> | undefined {
  if (
    typeof value !== "object" ||
    value === null ||
    !("count" in value) ||
    !("docs" in value)
  ) {
    return undefined;
  }
  const { count, docs } = value;
  const given = "example" in value ? value.example : undefined;
  const example = parseTwo(given);
  if (!isCount(count) || !isCount(docs)) {
    return undefined;
  }
  return given !== undefined && example === undefined
    ? undefined
    : { count, docs, example };
}

/** A fresh copy of one pair; undefined when a part breaks a limit. */
export function parsePair(value: unknown): WordPair | undefined {
  if (
    typeof value !== "object" ||
    value === null ||
    !("id" in value) ||
    !("words" in value)
  ) {
    return undefined;
  }
  const { id } = value;
  const words = parseTwo(value.words);
  const given = "sentences" in value ? value.sentences : undefined;
  const sentences = parseSentences(given);
  const edits = "edits" in value ? value.edits : undefined;
  if (!isId(id) || words === undefined) {
    return undefined;
  }
  if (given !== undefined && sentences === undefined) {
    return undefined;
  }
  return edits === undefined || isCount(edits)
    ? { id, words, sentences, edits }
    : undefined;
}

function parsePairsOutcome(value: object): PairsOutcome | undefined {
  if (!("kind" in value)) {
    return undefined;
  }
  if (value.kind === "failed") {
    return parseFailed(value);
  }
  if (value.kind !== "found" || !("pairs" in value) || !("onPage" in value)) {
    return undefined;
  }
  const pairs = parseList(value.pairs, MAX_PAIRS, parsePair);
  if (pairs === undefined) {
    return undefined;
  }
  let last = -1;
  const onPage = parseList(value.onPage, pairs.length, (place) => {
    if (!isCount(place) || place <= last || place >= pairs.length) {
      return undefined;
    }
    last = place;
    return place;
  });
  return onPage === undefined ? undefined : { kind: "found", pairs, onPage };
}

function parseGroup(value: unknown): BuiltInGroup | undefined {
  if (
    typeof value !== "object" ||
    value === null ||
    !("id" in value) ||
    !("words" in value)
  ) {
    return undefined;
  }
  const { id } = value;
  const words = parseList(value.words, MAX_GROUP_WORDS, (word) =>
    isShown(word) ? word : undefined,
  );
  return isId(id) && words !== undefined ? { id, words } : undefined;
}

function parseAnswerOutcome(value: object): AnswerOutcome | undefined {
  if (!("kind" in value)) {
    return undefined;
  }
  const { kind } = value;
  switch (kind) {
    case "saved": {
      const switchedOff =
        "switchedOff" in value
          ? parseList(value.switchedOff, MAX_SWITCHED_OFF, parseGroup)
          : undefined;
      return switchedOff === undefined ? undefined : { kind, switchedOff };
    }
    case "gone":
    case "id-taken":
    case "refused":
      return { kind };
    case "failed":
      return parseFailed(value);
    default:
      return undefined;
  }
}

/** Undefined for a reply of another kind too. */
export function parseTeamReply(
  kind: unknown,
  id: number,
  outcome: unknown,
): TeamReply | undefined {
  if (typeof outcome !== "object" || outcome === null) {
    return undefined;
  }
  if (kind === "dismiss-reply") {
    const parsed = parseDismissOutcome(outcome);
    return parsed === undefined ? undefined : { kind, id, outcome: parsed };
  }
  if (kind === "pairs-reply") {
    const parsed = parsePairsOutcome(outcome);
    return parsed === undefined ? undefined : { kind, id, outcome: parsed };
  }
  if (kind === "answer-reply") {
    const parsed = parseAnswerOutcome(outcome);
    return parsed === undefined ? undefined : { kind, id, outcome: parsed };
  }
  return undefined;
}
