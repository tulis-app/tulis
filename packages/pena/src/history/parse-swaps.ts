import { MAX_ID_LENGTH } from "../config/check-variants.js";
import { isObjectId } from "../git/ref-name.js";
import {
  MAX_CANDIDATE_PAIRS,
  MAX_SWAP_EXAMPLES,
  type CandidatePair,
  type GroupSwaps,
  type SwapDirection,
  type SwapEvidence,
  type SwapPlace,
  type SwapResult,
} from "./history-model.js";

const MAX_GROUPS = 10_000;
const MAX_WORD_LENGTH = 200;
const MAX_DIRECTIONS = 1_000;
const MAX_PATH_LENGTH = 4_096;

type Fields = Readonly<Record<string, unknown>>;

/** The own fields of a plain object with exactly these keys, or undefined. */
function fieldsOf(value: unknown, keys: readonly string[]): Fields | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return undefined;
  }
  const entries: [string, unknown][] = Object.entries(value);
  if (entries.length !== keys.length) {
    return undefined;
  }
  const fields: Record<string, unknown> = {};
  for (const [name, item] of entries) {
    if (!keys.includes(name)) {
      return undefined;
    }
    fields[name] = item;
  }
  return fields;
}

function isCount(value: unknown, least: number): value is number {
  return Number.isSafeInteger(value) && (value as number) >= least;
}

function isText(value: unknown, longest: number): value is string {
  return (
    typeof value === "string" && value.length >= 1 && value.length <= longest
  );
}

function parsePlace(value: unknown): SwapPlace | undefined {
  const fields = fieldsOf(value, ["commit", "path", "line"]);
  if (fields === undefined) {
    return undefined;
  }
  const { commit, path, line } = fields;
  if (
    typeof commit !== "string" ||
    !isObjectId(commit) ||
    !isText(path, MAX_PATH_LENGTH) ||
    !isCount(line, 1)
  ) {
    return undefined;
  }
  return { commit, path, line };
}

function parseDirection(value: unknown): SwapDirection | undefined {
  const fields = fieldsOf(value, [
    "from",
    "to",
    "swaps",
    "commits",
    "newestTime",
  ]);
  if (fields === undefined) {
    return undefined;
  }
  const { from, to, swaps, commits, newestTime } = fields;
  if (
    !isText(from, MAX_WORD_LENGTH) ||
    !isText(to, MAX_WORD_LENGTH) ||
    from === to ||
    !isCount(swaps, 1) ||
    !isCount(commits, 1) ||
    commits > swaps ||
    !isCount(newestTime, 0)
  ) {
    return undefined;
  }
  return { from, to, swaps, commits, newestTime };
}

/** Parses every item; undefined when the value is not an array in range or any item is wrong. */
function parseList<T>(
  value: unknown,
  least: number,
  most: number,
  parseItem: (item: unknown) => T | undefined,
): T[] | undefined {
  if (!Array.isArray(value) || value.length < least || value.length > most) {
    return undefined;
  }
  const items: T[] = [];
  for (const raw of value as readonly unknown[]) {
    const item = parseItem(raw);
    if (item === undefined) {
      return undefined;
    }
    items.push(item);
  }
  return items;
}

interface Evidence {
  readonly directions: SwapDirection[];
  readonly commits: number;
  readonly examples: SwapPlace[];
}

/** The evidence fields of an object (already known to have the right keys). */
function parseEvidence(fields: Fields): Evidence | undefined {
  const directions = parseList(
    fields["directions"],
    1,
    MAX_DIRECTIONS,
    parseDirection,
  );
  const examples = parseList(
    fields["examples"],
    0,
    MAX_SWAP_EXAMPLES,
    parsePlace,
  );
  const commits = fields["commits"];
  if (
    directions === undefined ||
    examples === undefined ||
    !isCount(commits, 1)
  ) {
    return undefined;
  }
  return { directions, commits, examples };
}

const EVIDENCE_KEYS = ["directions", "commits", "examples"];

/** The swap evidence a parsed JSON value holds (exactly the evidence keys), or undefined when any part is wrong. Pure. */
export function parseSwapEvidence(value: unknown): SwapEvidence | undefined {
  const fields = fieldsOf(value, EVIDENCE_KEYS);
  return fields === undefined ? undefined : parseEvidence(fields);
}

function parseGroup(value: unknown): GroupSwaps | undefined {
  const fields = fieldsOf(value, ["groupId", ...EVIDENCE_KEYS]);
  if (fields === undefined) {
    return undefined;
  }
  const groupId = fields["groupId"];
  const evidence = parseEvidence(fields);
  if (!isText(groupId, MAX_ID_LENGTH) || evidence === undefined) {
    return undefined;
  }
  return { groupId, ...evidence };
}

function parseCandidate(value: unknown): CandidatePair | undefined {
  const fields = fieldsOf(value, ["words", ...EVIDENCE_KEYS]);
  if (fields === undefined) {
    return undefined;
  }
  const words = parseList(fields["words"], 2, 2, (word) =>
    isText(word, MAX_WORD_LENGTH) && !word.includes("\u0000")
      ? word
      : undefined,
  );
  const evidence = parseEvidence(fields);
  const [first, second] = words ?? [];
  if (
    first === undefined ||
    second === undefined ||
    first >= second ||
    evidence === undefined
  ) {
    return undefined;
  }
  return { words: [first, second], ...evidence };
}

/** True when no two items give the same key. */
function allDifferent<T>(
  items: readonly T[],
  keyOf: (item: T) => string,
): boolean {
  return new Set(items.map(keyOf)).size === items.length;
}

/** The SwapResult a parsed JSON value holds, or undefined when any part is wrong. Pure. */
export function parseSwapResult(value: unknown): SwapResult | undefined {
  const fields = fieldsOf(value, [
    "groups",
    "candidates",
    "pairsOverLimit",
    "inCode",
    "inMarkup",
  ]);
  if (fields === undefined) {
    return undefined;
  }
  const groups = parseList(fields["groups"], 0, MAX_GROUPS, parseGroup);
  const candidates = parseList(
    fields["candidates"],
    0,
    MAX_CANDIDATE_PAIRS,
    parseCandidate,
  );
  const { pairsOverLimit, inCode, inMarkup } = fields;
  if (
    groups === undefined ||
    candidates === undefined ||
    !isCount(pairsOverLimit, 0) ||
    !isCount(inCode, 0) ||
    !isCount(inMarkup, 0) ||
    !allDifferent(groups, (group) => group.groupId) ||
    // Candidate words never hold a NUL (parseCandidate refuses it), so the NUL join is collision free.
    !allDifferent(candidates, (pair) => pair.words.join("\u0000"))
  ) {
    return undefined;
  }
  return { groups, candidates, pairsOverLimit, inCode, inMarkup };
}
