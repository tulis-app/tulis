import { rmdir } from "node:fs/promises";
import { join } from "node:path";
import {
  removeFile,
  removeFolderTree,
  retryWhileLocked,
} from "../paths/safe-file.js";
import {
  errorCode,
  resolveForRead,
  type RelativePath,
} from "../paths/safe-path.js";
import { STATS_PATH } from "../stats/stats-file.js";
import { CACHE_PATH, type CacheLocation } from "./cache-location.js";
import { retryOnRace, toCacheError } from "./cache-retry.js";
import { PENDING_PATH } from "./pending-state.js";

export interface ClearedData {
  /** The cache or the saved suggestions were there and were removed. */
  readonly cache: boolean;
  /** The local stats were removed. */
  readonly stats: boolean;
  /** The local stats are there and were left. */
  readonly statsKept: boolean;
}

/** The folder that holds everything Tulis saves in the git common folder. */
const SAVED_FOLDER = "tulis";

/** A link at `path` or on the way to it throws. */
async function exists(root: string, path: RelativePath): Promise<boolean> {
  const found = await retryWhileLocked(() =>
    resolveForRead(root, path, { allowLinks: false }),
  );
  return found !== undefined;
}

async function removeCacheFolder(root: string): Promise<boolean> {
  if (!(await exists(root, CACHE_PATH))) {
    return false;
  }
  // Another process may add a file while the folder is being emptied.
  await retryOnRace(() => removeFolderTree(root, CACHE_PATH));
  return true;
}

async function removeSavedFile(
  root: string,
  path: RelativePath,
): Promise<boolean> {
  let removed = false;
  await retryOnRace(async () => {
    removed = await removeFile(root, path);
  });
  return removed;
}

async function removeFolderIfEmpty(root: string): Promise<void> {
  try {
    await retryWhileLocked(() => rmdir(join(root, SAVED_FOLDER)));
  } catch (error) {
    const code = errorCode(error);
    if (code !== "ENOENT" && code !== "ENOTEMPTY" && code !== "EEXIST") {
      throw error;
    }
  }
}

/**
 * Deletes the cache and the saved suggestions, and the local stats when
 * `options.stats` is true. The stats are never read, so a damaged file or one
 * from a newer version goes too. A link on the way throws CacheError.
 */
export async function clearSavedData(
  location: CacheLocation,
  options: { readonly stats: boolean },
): Promise<ClearedData> {
  const root = location.gitCommonDir;
  try {
    const cacheFolder = await removeCacheFolder(root);
    const suggestions = await removeSavedFile(root, PENDING_PATH);
    const stats = options.stats && (await removeSavedFile(root, STATS_PATH));
    const statsKept = !options.stats && (await exists(root, STATS_PATH));
    await removeFolderIfEmpty(root);
    return { cache: cacheFolder || suggestions, stats, statsKept };
  } catch (error) {
    throw toCacheError(error);
  }
}
