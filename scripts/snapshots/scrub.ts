import { createHash } from "node:crypto";

/** Length of the fingerprint's hex part. */
export const FINGERPRINT_LENGTH = 12;

/** Strings under these property names are Tulis's own, so they stay. */
const KEEP_KEYS: ReadonlySet<string> = new Set([
  "file",
  "checkId",
  "dimension",
  "status",
  "kind",
  "reason",
  "scope",
  "linesChecked",
  "prodBranch",
  "prodRef",
  "prodCommit",
  "prodCommitDate",
  "frontmatterKey",
]);

/** A short lower-case word or dashed name, such as `title-case-colon`. */
const LABEL_PATTERN = /^[a-z0-9]+(?:[-_.][a-z0-9]+)*$/;
/** Property names of Tulis's own JSON are camelCase words. */
const PROPERTY_PATTERN = /^[a-z][a-zA-Z0-9]*$/;
const MAX_LABEL_LENGTH = 40;

/** "#" plus the first FINGERPRINT_LENGTH hex characters of SHA-256 of the text. */
export function fingerprint(text: string): string {
  const hex = createHash("sha256").update(text, "utf8").digest("hex");
  return `#${hex.slice(0, FINGERPRINT_LENGTH)}`;
}

function isLabel(text: string): boolean {
  return text.length <= MAX_LABEL_LENGTH && LABEL_PATTERN.test(text);
}

function scrubText(text: string): string {
  return isLabel(text) ? text : fingerprint(text);
}

function scrubKey(key: string): string {
  const isProperty =
    key.length <= MAX_LABEL_LENGTH && PROPERTY_PATTERN.test(key);
  return isProperty ? key : scrubText(key);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Sets an own property, even for the name `__proto__`. */
function setOwn(target: object, key: string, value: unknown): void {
  Object.defineProperty(target, key, {
    value,
    enumerable: true,
    writable: true,
    configurable: true,
  });
}

/** The key to use for `key` when some keys are already taken: adds ~2, ~3. */
export function uniqueKey(taken: ReadonlySet<string>, key: string): string {
  if (!taken.has(key)) {
    return key;
  }
  let number = 2;
  while (taken.has(`${key}~${String(number)}`)) {
    number += 1;
  }
  return `${key}~${String(number)}`;
}

function scrubString(text: string, keep: boolean): string {
  return keep ? text : scrubText(text);
}

function scrubArray(
  items: readonly unknown[],
  keepStrings: boolean,
): unknown[] {
  return items.map((item) =>
    typeof item === "string" ? scrubString(item, keepStrings) : scrub(item),
  );
}

function scrubObject(object: Record<string, unknown>): object {
  const hasCheckId = typeof object["checkId"] === "string";
  const result = {};
  const taken = new Set<string>();
  for (const [key, value] of Object.entries(object)) {
    // Both change from run to run, so a snapshot can't hold them.
    if (key === "tulisVersion" || key === "elapsedMs") {
      continue;
    }
    const outKey = uniqueKey(taken, scrubKey(key));
    taken.add(outKey);
    const keepText = KEEP_KEYS.has(key) || (key === "name" && hasCheckId);
    if (typeof value === "string") {
      setOwn(result, outKey, scrubString(value, keepText));
    } else if (Array.isArray(value)) {
      setOwn(result, outKey, scrubArray(value, key === "include"));
    } else {
      setOwn(result, outKey, scrub(value));
    }
  }
  return result;
}

function scrub(value: unknown): unknown {
  if (typeof value === "string") {
    return scrubText(value);
  }
  if (Array.isArray(value)) {
    return scrubArray(value, false);
  }
  if (isRecord(value)) {
    return scrubObject(value);
  }
  return value;
}

/**
 * Returns a copy of parsed JSON with every string that could come from a doc
 * replaced by its fingerprint. Numbers, booleans and null stay. See the
 * snapshot brief for the exact rules.
 */
export function scrubJson(value: unknown): unknown {
  return scrub(value);
}
