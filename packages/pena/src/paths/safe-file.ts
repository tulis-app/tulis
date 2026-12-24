import { randomBytes } from "node:crypto";
import { constants } from "node:fs";
import {
  lstat,
  mkdir,
  open,
  readdir,
  rename,
  rm,
  unlink,
} from "node:fs/promises";
import { join } from "node:path";
import {
  checkRelativePath,
  errorCode,
  isMissingError,
  SafePathError,
  type RelativePath,
} from "./safe-path.js";

const MAX_CHUNK_BYTES = 64 * 1024;
const LOCKED_RETRY_DELAYS_MS: readonly number[] = [50, 100, 200];

// The name of writeFileAtomic's temp file, and the test for such a name. A
// fixed short prefix, so a long target name can't push the temp name past the
// file system's limit.
const TEMP_NAME = /^\.tulis-write-[0-9a-f]{16}\.tmp$/;

function tempName(): string {
  return `.tulis-write-${randomBytes(8).toString("hex")}.tmp`;
}

/** True when `name` is the whole name of a temp file writeFileAtomic makes. */
export function isTempFileName(name: string): boolean {
  return TEMP_NAME.test(name);
}

/** O_NONBLOCK does not exist on Windows. */
const optionalConstants: Partial<typeof constants> = constants;

/**
 * Opens with O_NONBLOCK where it exists (a FIFO must not hang), must be a
 * regular file, at most maxBytes. Reads at most maxBytes + 1 bytes.
 */
export async function readRegularFileCapped(
  realFile: string,
  maxBytes: number,
): Promise<Buffer> {
  const handle = await open(
    realFile,
    constants.O_RDONLY | (optionalConstants.O_NONBLOCK ?? 0),
  );
  try {
    const info = await handle.stat();
    if (!info.isFile()) {
      throw new SafePathError("not-a-file");
    }
    if (info.size > maxBytes) {
      throw new SafePathError("too-large");
    }
    // The buffer follows the file's size, not the cap: a small file must not
    // allocate the whole cap. The loop still stops at maxBytes + 1 bytes, so a
    // file that grows after the stat can't make us read more.
    const cap = maxBytes + 1;
    const chunkSize = Math.min(info.size + 1, MAX_CHUNK_BYTES);
    const chunks: Buffer[] = [];
    let total = 0;
    while (total < cap) {
      const chunk = Buffer.alloc(Math.min(chunkSize, cap - total));
      const { bytesRead } = await handle.read(chunk, 0, chunk.length, null);
      if (bytesRead === 0) {
        break;
      }
      chunks.push(chunk.subarray(0, bytesRead));
      total += bytesRead;
    }
    if (total > maxBytes) {
      throw new SafePathError("too-large");
    }
    return Buffer.concat(chunks, total);
  } finally {
    await handle.close();
  }
}

export type WriteTarget =
  | { readonly kind: "missing" }
  | { readonly kind: "file"; readonly mode: number };

export interface WritePlan {
  /** Deepest existing real folder on the way (the root at least). */
  readonly existingFolder: string;
  /** Folder names still to create below existingFolder, in order. */
  readonly missingFolders: readonly string[];
  readonly fileName: string;
  readonly target: WriteTarget;
}

/** Is `folder` an existing real directory (not a link)? null when missing. */
async function checkFolder(folder: string): Promise<boolean | null> {
  try {
    const info = await lstat(folder);
    return info.isDirectory();
  } catch (error) {
    if (isMissingError(error)) {
      return null;
    }
    throw error;
  }
}

/**
 * Checks the path, lstats every existing folder (no links), and the target if
 * all folders exist (regular file, not a link).
 */
export async function planWrite(
  realRoot: string,
  path: RelativePath,
): Promise<WritePlan> {
  checkRelativePath(path);
  const folderNames = path.slice(0, -1);
  const fileName = path[path.length - 1];
  if (fileName === undefined) {
    throw new SafePathError("bad-name");
  }

  let current = realRoot;
  let missingFrom = folderNames.length;
  for (const [index, folderName] of folderNames.entries()) {
    const next = join(current, folderName);
    const state = await checkFolder(next);
    if (state === null) {
      missingFrom = index;
      break;
    }
    if (!state) {
      throw new SafePathError("not-a-real-folder");
    }
    current = next;
  }

  let target: WriteTarget = { kind: "missing" };
  if (missingFrom === folderNames.length) {
    try {
      const info = await lstat(join(current, fileName));
      if (!info.isFile()) {
        throw new SafePathError("not-a-file");
      }
      target = { kind: "file", mode: info.mode & 0o777 };
    } catch (error) {
      if (!isMissingError(error)) {
        throw error;
      }
    }
  }

  return {
    existingFolder: current,
    missingFolders: folderNames.slice(missingFrom),
    fileName,
    target,
  };
}

/**
 * Creates plan.missingFolders one level at a time, re-checking each with
 * lstat. Returns the target's folder.
 */
export async function createFolders(plan: WritePlan): Promise<string> {
  let current = plan.existingFolder;
  for (const folderName of plan.missingFolders) {
    current = join(current, folderName);
    await mkdir(current);
    if ((await checkFolder(current)) !== true) {
      throw new SafePathError("not-a-real-folder");
    }
  }
  return current;
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

/** Windows can refuse to rename or delete a file while another program has it open. */
export async function retryWhileLocked<T>(
  action: () => Promise<T>,
): Promise<T> {
  for (let attempt = 0; ; attempt += 1) {
    try {
      return await action();
    } catch (error) {
      const code = errorCode(error);
      const wait = LOCKED_RETRY_DELAYS_MS[attempt];
      if ((code !== "EPERM" && code !== "EBUSY") || wait === undefined) {
        throw error;
      }
      await delay(wait);
    }
  }
}

/**
 * Temp file in folder, then rename onto folder/name. The data is flushed to
 * disk before the rename unless `durable` is false (default true).
 */
export async function writeFileAtomic(
  folder: string,
  name: string,
  data: string | Uint8Array,
  mode: number,
  options?: { readonly durable?: boolean },
): Promise<void> {
  const durable = options?.durable ?? true;
  const temp = join(folder, tempName());
  try {
    const handle = await open(temp, "wx", mode);
    try {
      await handle.chmod(mode);
      if (typeof data === "string") {
        await handle.writeFile(data, "utf8");
      } else {
        await handle.writeFile(data);
      }
      if (durable) {
        await handle.sync();
      }
    } finally {
      await handle.close();
    }
    await retryWhileLocked(() => rename(temp, join(folder, name)));
  } catch (error) {
    await rm(temp, { force: true }).catch(() => undefined);
    throw error;
  }
}

/**
 * Deletes root/path and everything under it. Does nothing when it is missing.
 * Every segment, the last included, must be a real folder, never a link.
 * Links found inside are removed as links, never followed.
 */
export async function removeFolderTree(
  realRoot: string,
  path: RelativePath,
): Promise<void> {
  checkRelativePath(path);
  // The checks repeat on every try: a link may appear during the wait.
  await retryWhileLocked(async () => {
    let current = realRoot;
    for (const name of path) {
      current = join(current, name);
      const state = await checkFolder(current);
      if (state === null) {
        return;
      }
      if (!state) {
        throw new SafePathError("not-a-real-folder");
      }
    }
    await rm(current, { recursive: true, force: true });
  });
}

/**
 * Removes root/path when it is a regular file. false when it or a folder on
 * the way is missing. Every folder on the way must be a real folder
 * (SafePathError "not-a-real-folder"); a target that is a link or not a regular
 * file throws SafePathError "not-a-file" and is left alone.
 */
export async function removeFile(
  realRoot: string,
  path: RelativePath,
): Promise<boolean> {
  checkRelativePath(path);
  const fileName = path[path.length - 1];
  if (fileName === undefined) {
    throw new SafePathError("bad-name");
  }
  // The checks repeat on every try: a link may appear during the wait.
  return retryWhileLocked(async () => {
    let current = realRoot;
    for (const name of path.slice(0, -1)) {
      current = join(current, name);
      const state = await checkFolder(current);
      if (state === null) {
        return false;
      }
      if (!state) {
        throw new SafePathError("not-a-real-folder");
      }
    }
    const file = join(current, fileName);
    try {
      const info = await lstat(file);
      if (!info.isFile()) {
        throw new SafePathError("not-a-file");
      }
      await unlink(file);
      return true;
    } catch (error) {
      if (isMissingError(error)) {
        return false;
      }
      throw error;
    }
  });
}

/**
 * Names inside root/path, sorted by code unit. undefined when it is missing.
 * Every segment, the last included, must be a real folder, never a link
 * (SafePathError "not-a-real-folder").
 */
export async function listFolder(
  realRoot: string,
  path: RelativePath,
): Promise<readonly string[] | undefined> {
  checkRelativePath(path);
  let current = realRoot;
  for (const name of path) {
    current = join(current, name);
    const state = await checkFolder(current);
    if (state === null) {
      return undefined;
    }
    if (!state) {
      throw new SafePathError("not-a-real-folder");
    }
  }
  try {
    const names = await readdir(current);
    return names.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  } catch (error) {
    if (isMissingError(error)) {
      return undefined;
    }
    throw error;
  }
}
