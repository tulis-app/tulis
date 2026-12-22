import { createHash } from "node:crypto";
import type { VariantGroup } from "../config/variants-types.js";

/** Changes when the cache file layout or JSON shapes change. */
export const CACHE_FORMAT_VERSION = 1;

/**
 * Changes whenever preparation or extractor output changes, including
 * `word-forms.ts` and the term matcher rules. A UI-only release must not
 * change it.
 */
export const ANALYSIS_VERSION = 12;

export interface CacheKey {
  readonly formatVersion: number;
  readonly analysisVersion: number;
  readonly variantsHash: string;
}

const MAX_DEPTH = 4;

/** JSON with object keys sorted by code unit order, no spaces. */
function canonicalJson(value: unknown, depth: number): string {
  if (depth > MAX_DEPTH) {
    throw new Error("The value is nested too deeply to hash.");
  }
  if (Array.isArray(value)) {
    const items = value as readonly unknown[];
    return `[${items.map((item) => canonicalJson(item, depth + 1)).join(",")}]`;
  }
  if (typeof value === "object" && value !== null) {
    const record = value as Readonly<Record<string, unknown>>;
    const parts: string[] = [];
    for (const name of Object.keys(record).sort()) {
      const item = record[name];
      if (item !== undefined) {
        parts.push(`${JSON.stringify(name)}:${canonicalJson(item, depth + 1)}`);
      }
    }
    return `{${parts.join(",")}}`;
  }
  return JSON.stringify(value);
}

/**
 * SHA-256 (64 lower hex) of the canonical JSON of the resolved groups. A chosen
 * term is left out: it does not change what is read from the docs.
 */
export function hashVariantGroups(groups: readonly VariantGroup[]): string {
  const read = groups.map((group) =>
    group.kind === "synonym" ? { ...group, preferred: undefined } : group,
  );
  return createHash("sha256")
    .update(canonicalJson(read, 0), "utf8")
    .digest("hex");
}

/** Uses CACHE_FORMAT_VERSION and ANALYSIS_VERSION. */
export function createCacheKey(groups: readonly VariantGroup[]): CacheKey {
  return {
    formatVersion: CACHE_FORMAT_VERSION,
    analysisVersion: ANALYSIS_VERSION,
    variantsHash: hashVariantGroups(groups),
  };
}

export function isSameCacheKey(a: CacheKey, b: CacheKey): boolean {
  return (
    a.formatVersion === b.formatVersion &&
    a.analysisVersion === b.analysisVersion &&
    a.variantsHash === b.variantsHash
  );
}
