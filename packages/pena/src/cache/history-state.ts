import { isObjectId } from "../git/ref-name.js";
import { readCacheJson, writeCacheText } from "./cache-file.js";
import { CACHE_PATH } from "./cache-location.js";
import type { OpenCache } from "./open-cache.js";

/** The largest history file, 4 KiB. */
const MAX_HISTORY_STATE_BYTES = 4 * 1024;

const HISTORY_STATE_PATH: readonly string[] = [...CACHE_PATH, "history.json"];

/** Where the history read stopped last time. */
export interface HistoryState {
  /** The last prod commit read; undefined when there is no resume point. */
  readonly lastCommit: string | undefined;
}

const NO_RESUME_POINT: HistoryState = { lastCommit: undefined };

/** The commit a parsed history.json names, or undefined when it is invalid. */
function toLastCommit(value: unknown): string | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return undefined;
  }
  const entries: [string, unknown][] = Object.entries(value);
  const [first] = entries;
  if (entries.length !== 1 || first?.[0] !== "lastCommit") {
    return undefined;
  }
  const lastCommit = first[1];
  return typeof lastCommit === "string" && isObjectId(lastCommit)
    ? lastCommit
    : undefined;
}

/**
 * Missing or damaged reads as "no resume point". A link on the way throws
 * CacheError, as other cache reads do.
 */
export async function readHistoryState(
  cache: OpenCache,
): Promise<HistoryState> {
  const read = await readCacheJson(
    cache,
    HISTORY_STATE_PATH,
    MAX_HISTORY_STATE_BYTES,
  );
  if (read.kind !== "found") {
    return NO_RESUME_POINT;
  }
  return { lastCommit: toLastCommit(read.value) };
}

/** Saves the resume point. Throws Error for an ID that is not a full object ID. */
export async function writeHistoryState(
  cache: OpenCache,
  state: { readonly lastCommit: string },
): Promise<void> {
  if (!isObjectId(state.lastCommit)) {
    throw new Error("The resume point is not a full object ID.");
  }
  const text = JSON.stringify({ lastCommit: state.lastCommit });
  await writeCacheText(
    cache,
    HISTORY_STATE_PATH,
    text,
    MAX_HISTORY_STATE_BYTES,
  );
}
