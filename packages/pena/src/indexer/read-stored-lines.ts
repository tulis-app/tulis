import { readBlobEntry } from "../cache/blob-entries.js";
import type { OpenCache } from "../cache/open-cache.js";
import {
  storedLineKey,
  type StoredLine,
  type StoredLines,
  type StoredTemplateLine,
} from "../checker/evidence-model.js";
import { settleTemplate } from "../templates/count-templates.js";
import type { ProductNames } from "../templates/template-types.js";
import { parseDocAnalysis } from "./analysis-entry.js";
import { settleHeadingCase } from "./settle-heading-case.js";

/**
 * The first stored observation of each wanted key (storedLineKey) in one
 * blob's analysis, after settleHeadingCase with the run's proper nouns;
 * undefined unless the entry is found and analysed. Never rejects for a
 * missing or damaged entry.
 *
 * `templates` (optional) says which settled template texts are wanted, each
 * with its templateHash: the first stored sentence of each is kept with its
 * offsets. Only texts in that map are looked at, so nothing is hashed here.
 */
export async function readStoredLines(
  cache: OpenCache,
  blobId: string,
  wanted: ReadonlySet<string>,
  properNouns: ReadonlySet<string>,
  templates?: {
    readonly hashByText: ReadonlyMap<string, string>;
    readonly productNames: ProductNames;
  },
): Promise<StoredLines | undefined> {
  const read = await readBlobEntry(cache, blobId, parseDocAnalysis);
  if (read.kind !== "found" || read.value.kind !== "analysed") {
    return undefined;
  }
  const lines = new Map<string, StoredLine>();
  for (const observation of settleHeadingCase(read.value, properNouns)) {
    const key = storedLineKey(observation.dimension, observation.value);
    if (wanted.has(key) && !lines.has(key)) {
      lines.set(key, { line: observation.line, text: observation.text });
    }
  }
  if (templates === undefined || templates.hashByText.size === 0) {
    return { syntax: read.value.syntax, lines };
  }
  const found = new Map<string, StoredTemplateLine>();
  for (const template of read.value.templates) {
    const hash = templates.hashByText.get(
      settleTemplate(template, templates.productNames),
    );
    if (hash !== undefined && !found.has(hash)) {
      found.set(hash, {
        line: template[1],
        start: template[3],
        end: template[4],
      });
    }
  }
  return { syntax: read.value.syntax, lines, templates: found };
}
