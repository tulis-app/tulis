import { createHash } from "node:crypto";
import type { TulisConfig } from "../config/config-types.js";

const SETTINGS_HASH_VERSION = 2;

/** SHA-256 hex of the settings that change a built index but are not in the cache key: include, exclude, defaultExcludes, docTypes (frontmatterKey, rules), maxFileSize, product names (undefined counts as none) and tuning.recencyHalfLifeDays (it sets each doc's weight). Threshold, minDocs, the other tuning values and prodBranch do not change a built index and are left out. */
export function indexSettingsHash(
  config: TulisConfig,
  productNames: readonly string[] | undefined,
): string {
  // Key order is fixed here, so equal settings always give the same text.
  const settings = {
    version: SETTINGS_HASH_VERSION,
    include: config.include,
    exclude: config.exclude,
    defaultExcludes: config.defaultExcludes,
    frontmatterKey: config.docTypes.frontmatterKey ?? null,
    rules: config.docTypes.rules.map((rule) => ({
      type: rule.type,
      include: rule.include,
    })),
    maxFileSize: config.maxFileSize,
    productNames: productNames ?? [],
    recencyHalfLifeDays: config.tuning.recencyHalfLifeDays,
  };
  return createHash("sha256").update(JSON.stringify(settings)).digest("hex");
}
