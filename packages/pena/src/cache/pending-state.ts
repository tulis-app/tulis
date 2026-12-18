import {
  MAX_PENDING_GROUPS,
  MAX_TEMPLATE_VARIANT_EXAMPLES,
  type PendingGroup,
  type PendingGroups,
  type PendingTemplateEvidence,
  type TemplateVariantExample,
} from "../discovery/pending-types.js";
import { isValidId } from "../discovery/review-ids.js";
import type { SwapEvidence } from "../history/history-model.js";
import { parseSwapEvidence } from "../history/parse-swaps.js";
import { readCacheJson, toJsonText, writeCacheText } from "./cache-file.js";
import { type CacheLocation } from "./cache-location.js";
import type { OpenCache } from "./open-cache.js";

/** The largest pending file, 8 MiB. */
const MAX_PENDING_BYTES = 8 * 1024 * 1024;

/**
 * The saved list sits beside the cache folder, not inside it, so a cache
 * rebuild (a changed word group, for example) does not delete it. It is
 * filtered against the current word groups whenever it is read.
 */
export const PENDING_PATH: readonly string[] = ["tulis", "pending.json"];

const MAX_WORD_LENGTH = 200;
const MAX_TEMPLATE_TEXT_LENGTH = 500;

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

function parseExample(value: unknown): TemplateVariantExample | undefined {
  const fields = fieldsOf(value, ["first", "second"]);
  if (fields === undefined) return undefined;
  const { first, second } = fields;
  if (
    !isText(first, MAX_TEMPLATE_TEXT_LENGTH) ||
    !isText(second, MAX_TEMPLATE_TEXT_LENGTH)
  ) {
    return undefined;
  }
  return { first, second };
}

function parseTemplates(value: unknown): PendingTemplateEvidence | undefined {
  const fields = fieldsOf(value, ["templatePairs", "docs", "examples"]);
  if (fields === undefined) return undefined;
  const { templatePairs, docs, examples } = fields;
  if (
    !isCount(templatePairs, 1) ||
    !isCount(docs, 0) ||
    !Array.isArray(examples) ||
    examples.length > MAX_TEMPLATE_VARIANT_EXAMPLES
  ) {
    return undefined;
  }
  const parsed: TemplateVariantExample[] = [];
  for (const raw of examples as readonly unknown[]) {
    const example = parseExample(raw);
    if (example === undefined) return undefined;
    parsed.push(example);
  }
  return { templatePairs, docs, examples: parsed };
}

/** A stored word: a short text with no NUL (the join key must stay unambiguous). */
function isWord(value: unknown): value is string {
  return isText(value, MAX_WORD_LENGTH) && !value.includes("\u0000");
}

function parseWords(value: unknown): readonly [string, string] | undefined {
  if (!Array.isArray(value) || value.length !== 2) return undefined;
  const [first, second] = value as readonly unknown[];
  if (!isWord(first) || !isWord(second) || first >= second) return undefined;
  return [first, second];
}

function parseGroup(value: unknown): PendingGroup | undefined {
  const fields = fieldsOf(value, ["id", "words", "templates", "history"]);
  if (fields === undefined) return undefined;
  const { id } = fields;
  const words = parseWords(fields["words"]);
  const templatesRaw = fields["templates"];
  const historyRaw = fields["history"];
  const templates =
    templatesRaw === null ? undefined : parseTemplates(templatesRaw);
  const history: SwapEvidence | undefined =
    historyRaw === null ? undefined : parseSwapEvidence(historyRaw);
  if (
    typeof id !== "string" ||
    !isValidId(id) ||
    words === undefined ||
    (templatesRaw !== null && templates === undefined) ||
    (historyRaw !== null && history === undefined) ||
    (templates === undefined && history === undefined)
  ) {
    return undefined;
  }
  return { id, words, templates, history };
}

/** The pending groups a parsed pending.json holds, or undefined when any part is wrong. */
function toPendingGroups(value: unknown): PendingGroups | undefined {
  const fields = fieldsOf(value, ["groups", "overLimit"]);
  if (fields === undefined) return undefined;
  const { groups: rawGroups, overLimit } = fields;
  if (
    !Array.isArray(rawGroups) ||
    rawGroups.length > MAX_PENDING_GROUPS ||
    !isCount(overLimit, 0)
  ) {
    return undefined;
  }
  const groups: PendingGroup[] = [];
  const ids = new Set<string>();
  const pairs = new Set<string>();
  for (const raw of rawGroups as readonly unknown[]) {
    const group = parseGroup(raw);
    if (group === undefined) return undefined;
    const pair = group.words.join("\u0000");
    if (ids.has(group.id) || pairs.has(pair)) return undefined;
    ids.add(group.id);
    pairs.add(pair);
    groups.push(group);
  }
  return { groups, overLimit };
}

/** What gets written for one group: undefined evidence becomes null, so the keys are always there. */
function toStored(group: PendingGroup): Record<string, unknown> {
  return {
    id: group.id,
    words: group.words,
    templates: group.templates ?? null,
    history: group.history ?? null,
  };
}

/** Missing, damaged or old-format reads as undefined. A link on the way throws CacheError, as other cache reads do. */
export async function readPendingGroups(
  cache: OpenCache,
): Promise<PendingGroups | undefined> {
  const read = await readCacheJson(cache, PENDING_PATH, MAX_PENDING_BYTES);
  return read.kind === "found" ? toPendingGroups(read.value) : undefined;
}

/**
 * Reads the saved list without opening the cache, so a changed cache key
 * never deletes anything. Missing, damaged or old-format reads as undefined.
 * A link on the way throws CacheError.
 */
export async function readSavedPendingGroups(
  location: CacheLocation,
): Promise<PendingGroups | undefined> {
  const read = await readCacheJson(
    { location },
    PENDING_PATH,
    MAX_PENDING_BYTES,
  );
  return read.kind === "found" ? toPendingGroups(read.value) : undefined;
}

/**
 * Saves the groups in one atomic write. Throws Error for a group ID that is
 * not valid; CacheError("too-large") when the JSON is over 8 MiB (nothing
 * written).
 */
export async function writePendingGroups(
  cache: OpenCache,
  pending: PendingGroups,
): Promise<void> {
  if (!pending.groups.every((group) => isValidId(group.id))) {
    throw new Error("A pending group ID is not valid.");
  }
  const text = toJsonText({
    groups: pending.groups.map(toStored),
    overLimit: pending.overLimit,
  });
  await writeCacheText(cache, PENDING_PATH, text, MAX_PENDING_BYTES);
}
