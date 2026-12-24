import { rmdir } from "node:fs/promises";
import { join } from "node:path";
import {
  isTempFileName,
  listFolder,
  removeFile,
  removeFolderTree,
  retryWhileLocked,
} from "../paths/safe-file.js";
import {
  errorCode,
  resolveForRead,
  SafePathError,
  type RelativePath,
} from "../paths/safe-path.js";
import { STATS_PATH } from "../stats/stats-file.js";
import { CACHE_PATH, type CacheLocation } from "./cache-location.js";
import { retryOnRace, toCacheError } from "./cache-retry.js";
import { PENDING_PATH } from "./pending-state.js";

export interface ClearedData {
  /** The cache, the saved suggestions or a temp file were removed. */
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

/** Like removeSavedFile, but a link or folder of that name is left alone. */
async function removeTempFile(root: string, name: string): Promise<boolean> {
  try {
    return await removeSavedFile(root, [SAVED_FOLDER, name]);
  } catch (error) {
    if (error instanceof SafePathError && error.problem === "not-a-file") {
      return false;
    }
    throw error;
  }
}

/**
 * Removes the temp files that a run stopped in the middle of a write can leave
 * in the saved folder. They may hold saved words or counts.
 */
async function removeTempFiles(root: string): Promise<boolean> {
  const names = (await listFolder(root, [SAVED_FOLDER])) ?? [];
  let removed = false;
  for (const name of names.filter(isTempFileName)) {
    if (await removeTempFile(root, name)) {
      removed = true;
    }
  }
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
 * Deletes the cache, the saved suggestions and leftover temp files, and the
 * local stats when `options.stats` is true. The stats are never read, so a damaged file or one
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
    const tempFiles = await removeTempFiles(root);
    await removeFolderIfEmpty(root);
    const cache = cacheFolder || suggestions || tempFiles;
    return { cache, stats, statsKept };
  } catch (error) {
    throw toCacheError(error);
  }
}
