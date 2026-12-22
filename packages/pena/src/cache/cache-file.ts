import {
  createFolders,
  planWrite,
  readRegularFileCapped,
  writeFileAtomic,
} from "../paths/safe-file.js";
import {
  errorCode,
  resolveForRead,
  SafePathError,
  type RelativePath,
} from "../paths/safe-path.js";
import { CacheError } from "./cache-error.js";
import { retryOnRace, toCacheError } from "./cache-retry.js";
import type { OpenCache } from "./open-cache.js";

export type CacheRead<T> =
  | { readonly kind: "missing" }
  | { readonly kind: "bad"; readonly reason: string }
  | { readonly kind: "found"; readonly value: T };

/** JSON.stringify gives undefined for a function, but its type says string. */
function stringify(data: unknown): string | undefined {
  return JSON.stringify(data);
}

/**
 * JSON text of data for a cache file. JSON.stringify gives undefined for a
 * function (its type says string) and throws for a loop; both are
 * CacheError("unreadable").
 */
export function toJsonText(data: unknown): string {
  let json: string | undefined;
  try {
    json = stringify(data);
  } catch (error) {
    throw new CacheError("unreadable", { cause: error });
  }
  if (json === undefined) {
    throw new CacheError("unreadable");
  }
  return json;
}

/**
 * Reads and parses one JSON file below the cache. A link on the way throws
 * CacheError("not-a-real-folder"). Damage of any other kind is "bad".
 */
export async function readCacheJson(
  cache: Pick<OpenCache, "location">,
  path: RelativePath,
  maxBytes: number,
): Promise<CacheRead<unknown>> {
  let bytes: Buffer;
  try {
    const file = await resolveForRead(cache.location.gitCommonDir, path, {
      allowLinks: false,
    });
    if (file === undefined) {
      return { kind: "missing" };
    }
    try {
      bytes = await readRegularFileCapped(file, maxBytes);
    } catch (error) {
      if (error instanceof SafePathError && error.problem === "too-large") {
        return { kind: "bad", reason: "The cache file is too large." };
      }
      if (error instanceof SafePathError && error.problem === "not-a-file") {
        return { kind: "bad", reason: "The cache file is not a regular file." };
      }
      if (errorCode(error) === "ENOENT") {
        return { kind: "missing" };
      }
      throw error;
    }
  } catch (error) {
    throw toCacheError(error);
  }

  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return { kind: "bad", reason: "The cache file is not valid UTF-8 text." };
  }
  try {
    return { kind: "found", value: JSON.parse(text) as unknown };
  } catch {
    return { kind: "bad", reason: "The cache file is not valid JSON." };
  }
}

/**
 * Writes one text file below the cache, creating folders. Nothing is written
 * when the text is over maxBytes (CacheError("too-large")). `durable` flushes
 * the file to disk, for data that can't be rebuilt.
 */
export async function writeCacheText(
  cache: Pick<OpenCache, "location">,
  path: RelativePath,
  text: string,
  maxBytes: number,
  options?: { readonly durable?: boolean },
): Promise<void> {
  if (Buffer.byteLength(text, "utf8") > maxBytes) {
    throw new CacheError("too-large");
  }
  const root = cache.location.gitCommonDir;
  await retryOnRace(async () => {
    const plan = await planWrite(root, path);
    const folder = await createFolders(plan);
    // The cache is disposable: skipping fsync is 25 times faster, and a torn
    // file after a power cut reads back as "bad", so Tulis just re-reads it.
    // Only a caller whose data can't be rebuilt asks for a durable write.
    await writeFileAtomic(folder, plan.fileName, text, 0o644, {
      durable: options?.durable ?? false,
    });
  }).catch((error: unknown) => {
    throw toCacheError(error);
  });
}
