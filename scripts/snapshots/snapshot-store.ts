import { randomBytes } from "node:crypto";
import { mkdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { SNAPSHOT_FORMAT_VERSION } from "./snapshot-types.ts";
import type { CorpusSnapshot } from "./snapshot-types.ts";

/** Approved files are far smaller than this; a bigger file is not ours. */
export const MAX_APPROVED_BYTES = 32 * 1024 * 1024;

const COMMIT_PATTERN = /^[0-9a-f]{40}$/;
const CORPUS_NAME_PATTERN = /^[a-z0-9]+(?:[-_.][a-z0-9]+)*$/;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isPageCheck(value: unknown): boolean {
  return (
    isRecord(value) &&
    typeof value["file"] === "string" &&
    typeof value["exitCode"] === "number" &&
    "result" in value
  );
}

function isCorpusSnapshot(
  value: unknown,
  corpus: string,
): value is CorpusSnapshot {
  return (
    isRecord(value) &&
    value["formatVersion"] === SNAPSHOT_FORMAT_VERSION &&
    value["corpus"] === corpus &&
    typeof value["commit"] === "string" &&
    COMMIT_PATTERN.test(value["commit"]) &&
    "report" in value &&
    Array.isArray(value["checks"]) &&
    value["checks"].every(isPageCheck)
  );
}

/** A corpus name becomes part of a file name, so it must be a plain label. */
function approvedPath(approvedDir: string, corpus: string): string {
  if (!CORPUS_NAME_PATTERN.test(corpus)) {
    throw new Error(`Not a valid corpus name: ${corpus}`);
  }
  return join(approvedDir, `${corpus}.json`);
}

function isMissingFile(error: unknown): boolean {
  return error instanceof Error && "code" in error && error.code === "ENOENT";
}

async function readTextIfPresent(
  path: string,
  label: string,
  maxBytes: number,
): Promise<string | undefined> {
  let size: number;
  try {
    size = (await stat(path)).size;
  } catch (error) {
    if (isMissingFile(error)) {
      return undefined;
    }
    throw new Error(`Approved snapshot ${label} could not be read.`, {
      cause: error,
    });
  }
  if (size > maxBytes) {
    throw new Error(`Approved snapshot ${label} is too big to read.`);
  }
  try {
    return await readFile(path, "utf8");
  } catch (error) {
    throw new Error(`Approved snapshot ${label} could not be read.`, {
      cause: error,
    });
  }
}

/**
 * Reads `<approvedDir>/<corpus>.json`. Returns undefined when the file does
 * not exist. Throws (naming the file) when it cannot be trusted.
 */
export async function readApproved(
  approvedDir: string,
  corpus: string,
  maxBytes: number = MAX_APPROVED_BYTES,
): Promise<CorpusSnapshot | undefined> {
  const label = `${corpus}.json`;
  const text = await readTextIfPresent(
    approvedPath(approvedDir, corpus),
    label,
    maxBytes,
  );
  if (text === undefined) {
    return undefined;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (error) {
    throw new Error(`Approved snapshot ${label} is not valid JSON.`, {
      cause: error,
    });
  }
  if (!isCorpusSnapshot(parsed, corpus)) {
    throw new Error(
      `Approved snapshot ${label} is not a snapshot of this corpus in the current format.`,
    );
  }
  return parsed;
}

/** Writes atomically: a temp file in the same folder, then a rename. */
export async function writeApproved(
  approvedDir: string,
  snapshot: CorpusSnapshot,
): Promise<void> {
  const path = approvedPath(approvedDir, snapshot.corpus);
  await mkdir(approvedDir, { recursive: true });
  const temp = `${path}.${randomBytes(6).toString("hex")}.tmp`;
  try {
    await writeFile(temp, `${JSON.stringify(snapshot, null, 2)}\n`, "utf8");
    await rename(temp, path);
  } catch (error) {
    await rm(temp, { force: true });
    throw error;
  }
}
