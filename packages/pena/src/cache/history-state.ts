import { isObjectId } from "../git/ref-name.js";
import { parseSwapResult } from "../history/parse-swaps.js";
import type { SwapResult } from "../history/history-model.js";
import { readCacheJson, toJsonText, writeCacheText } from "./cache-file.js";
import { CACHE_PATH } from "./cache-location.js";
import type { OpenCache } from "./open-cache.js";

/** The largest history file, 32 MiB. */
const MAX_HISTORY_STATE_BYTES = 32 * 1024 * 1024;

const HISTORY_STATE_PATH: readonly string[] = [...CACHE_PATH, "history.json"];

const HASH_LENGTH = 64;

/** What the history passes so far have stored. */
export interface HistoryState {
  /** The prod commit the last stored pass read up to. Full object ID. */
  readonly lastCommit: string;
  /** Hash of the doc selection settings the evidence was read with. 64 lower-case hex characters. */
  readonly docSettingsHash: string;
  /** The swaps found in every stored pass, added together. */
  readonly swaps: SwapResult;
}

/** True for 64 lower-case hex characters. */
function isHash(value: string): boolean {
  if (value.length !== HASH_LENGTH) {
    return false;
  }
  for (const char of value) {
    if (!((char >= "0" && char <= "9") || (char >= "a" && char <= "f"))) {
      return false;
    }
  }
  return true;
}

/** The state a parsed history.json holds, or undefined when any part is wrong. */
function toHistoryState(value: unknown): HistoryState | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return undefined;
  }
  const entries: [string, unknown][] = Object.entries(value);
  if (entries.length !== 3) {
    return undefined;
  }
  const fields = new Map(entries);
  const lastCommit = fields.get("lastCommit");
  const docSettingsHash = fields.get("docSettingsHash");
  if (
    typeof lastCommit !== "string" ||
    !isObjectId(lastCommit) ||
    typeof docSettingsHash !== "string" ||
    !isHash(docSettingsHash) ||
    !fields.has("swaps")
  ) {
    return undefined;
  }
  const swaps = parseSwapResult(fields.get("swaps"));
  return swaps === undefined
    ? undefined
    : { lastCommit, docSettingsHash, swaps };
}

/** Missing, damaged or old-format reads as undefined. A link on the way throws CacheError, as other cache reads do. */
export async function readHistoryState(
  cache: OpenCache,
): Promise<HistoryState | undefined> {
  const read = await readCacheJson(
    cache,
    HISTORY_STATE_PATH,
    MAX_HISTORY_STATE_BYTES,
  );
  return read.kind === "found" ? toHistoryState(read.value) : undefined;
}

/**
 * Saves the state in one atomic write. Throws Error for a lastCommit that is
 * not a full object ID or a docSettingsHash that is not 64 lower-case hex;
 * CacheError("too-large") when the JSON is over the cap (nothing written).
 */
export async function writeHistoryState(
  cache: OpenCache,
  state: HistoryState,
): Promise<void> {
  if (!isObjectId(state.lastCommit)) {
    throw new Error("The resume point is not a full object ID.");
  }
  if (!isHash(state.docSettingsHash)) {
    throw new Error(
      "The doc settings hash is not 64 lower-case hex characters.",
    );
  }
  const text = toJsonText({
    lastCommit: state.lastCommit,
    docSettingsHash: state.docSettingsHash,
    swaps: state.swaps,
  });
  await writeCacheText(
    cache,
    HISTORY_STATE_PATH,
    text,
    MAX_HISTORY_STATE_BYTES,
  );
}
