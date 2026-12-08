import { createCacheKey } from "../cache/cache-key.js";
import { findCacheLocation } from "../cache/cache-location.js";
import { openCache } from "../cache/open-cache.js";
import type { VariantGroup } from "../config/variants-types.js";
import type { GitRunner } from "../git/git-runner.js";
import {
  readLastChangedDates,
  type ReadLastChangedOptions,
} from "../git/last-changed.js";
import { openBlobReader, type BlobReader } from "../git/blob-reader.js";
import type { BuiltIndex, IndexedDoc } from "../indexer/build-index.js";
import { evidenceFor } from "../extract/run-extractors.js";
import { readStoredLines } from "../indexer/read-stored-lines.js";
import {
  storedLineKey,
  type CheckEvidence,
  type CheckEvidenceRequest,
  type StoredTemplateLine,
} from "./evidence-model.js";
import { orderEvidenceDocs, pickCheckEvidence } from "./pick-evidence.js";

export interface CollectCheckEvidenceOptions {
  readonly runner: GitRunner;
  /** The same groups buildIndex was given. */
  readonly groups: readonly VariantGroup[];
  readonly index: BuiltIndex;
  /** The checked page's repo-relative path, as given to checkPage. */
  readonly pagePath: string;
  readonly requests: readonly CheckEvidenceRequest[];
  /** Templates to find example sentences for (rewrite suggestions). */
  readonly templates?: {
    /** templateHash of each rewrite's matched template. */
    readonly hashes: readonly string[];
    /** Prod copies larger than this many UTF-8 bytes are not read (config.maxFileSize). */
    readonly maxFileSize: number;
  };
  /** Passed to readLastChangedDates. */
  readonly lastChanged?: ReadLastChangedOptions;
}

const BOM = "\uFEFF";

/**
 * Reads the text of the sentences for template examples: each picked doc's
 * blob once, opened lazily so nothing is read when no sentence is wanted.
 * Never rejects; a blob that cannot be read, is too large or whose offsets do
 * not fit gives undefined.
 */
function createTemplateTextReader(
  runner: GitRunner,
  maxFileSize: number,
): {
  readonly read: (
    doc: IndexedDoc,
    line: StoredTemplateLine,
  ) => Promise<string | undefined>;
  readonly close: () => Promise<void>;
} {
  let reader: BlobReader | undefined;
  const texts = new Map<string, Promise<string | undefined>>();

  const load = async (blobId: string): Promise<string | undefined> => {
    try {
      reader ??= openBlobReader(runner, { maxBlobBytes: maxFileSize });
      const blob = await reader.read(blobId);
      if (blob.kind !== "content") return undefined;
      const text = blob.content.toString("utf8");
      // Offsets count from the parsed source, which has no leading BOM.
      return text.startsWith(BOM) ? text.slice(BOM.length) : text;
    } catch {
      return undefined;
    }
  };

  return {
    read: async (doc, line) => {
      let pending = texts.get(doc.blobId);
      if (pending === undefined) {
        pending = load(doc.blobId);
        texts.set(doc.blobId, pending);
      }
      const text = await pending;
      // Offsets come from the cache: check them against this exact text.
      if (
        text === undefined ||
        !Number.isInteger(line.start) ||
        !Number.isInteger(line.end) ||
        line.start < 0 ||
        line.start >= line.end ||
        line.end > text.length
      ) {
        return undefined;
      }
      return evidenceFor(
        text,
        { start: line.start, end: line.end },
        line.start,
      );
    },
    close: async () => {
      try {
        await reader?.close();
      } catch {
        // The read is over and the reader is only for reading: nothing to undo.
      }
    },
  };
}

/**
 * Up to MAX_CHECK_EVIDENCE evidence lines per request, from prod docs other
 * than the page itself: same-folder docs first, then the newest docs. A
 * missing or damaged cache entry only counts in `unavailableDocs`, and a
 * history that cannot be read only sets `datesStatus`. Rejects only for
 * cache-opening errors. With no requests and no templates, runs no git and
 * opens no cache. Example sentences for `options.templates` come from the
 * same docs and the same pass as the requests' evidence.
 */
export async function collectCheckEvidence(
  options: CollectCheckEvidenceOptions,
): Promise<CheckEvidence> {
  const { index, pagePath, requests } = options;
  const templateHashes = options.templates?.hashes ?? [];
  if (requests.length === 0 && templateHashes.length === 0) {
    return {
      get: () => [],
      getTemplate: () => [],
      unavailableDocs: 0,
      datesStatus: "complete",
    };
  }
  const analysed = index.docs.filter((doc) => doc.outcome === "analysed");
  const cache = await openCache(
    await findCacheLocation(options.runner),
    createCacheKey(options.groups),
  );

  const datePaths = new Set(
    analysed.map((doc) => doc.path).filter((path) => path !== pagePath),
  );
  const last = await readLastChangedDates(
    options.runner,
    index.prod.commit,
    datePaths,
    options.lastChanged,
  );
  const docs = orderEvidenceDocs(analysed, pagePath, last.dates);

  const wanted = new Set(
    requests.map((request) => storedLineKey(request.dimension, request.value)),
  );
  // Settled template text to hash, for the templates asked for. A hash the
  // index does not know has no text to match, so it gets no examples.
  const hashByText = new Map<string, string>();
  for (const hash of templateHashes) {
    const count = index.templates.repo.get(hash);
    if (count !== undefined) hashByText.set(count.text, hash);
  }
  const textReader = createTemplateTextReader(
    options.runner,
    options.templates?.maxFileSize ?? 0,
  );
  let picked;
  try {
    picked = await pickCheckEvidence({
      docs,
      requests,
      readLines: (blobId) =>
        cache.rebuilt
          ? Promise.resolve(undefined)
          : readStoredLines(cache, blobId, wanted, index.properNouns, {
              hashByText,
              productNames: index.properNounForms,
            }),
      templateHashes: [...hashByText.values()],
      readTemplateText: textReader.read,
    });
  } finally {
    await textReader.close();
  }
  return {
    get: (request) => picked.get(request),
    getTemplate: (hash) => picked.getTemplate(hash),
    unavailableDocs: picked.unavailableDocs,
    datesStatus: last.status,
  };
}
