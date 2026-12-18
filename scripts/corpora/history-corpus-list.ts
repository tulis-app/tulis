import { readFileSync, statSync } from "node:fs";
import { loadCorpusList, type Corpus } from "./corpus-list.ts";

/** One corpus to fetch with its git history. */
export interface HistoryCorpus {
  /** The corpus from corpora.json: url, branch, commit and docs path. */
  readonly corpus: Corpus;
  /** Number of commits to fetch. Absent means the full history with all file contents. */
  readonly depth: number | undefined;
  /** The download is stopped when the folder grows past this many MB. */
  readonly maxDownloadMB: number;
}

export const MAX_HISTORY_CORPUS_LIST_BYTES = 64 * 1024;
export const MAX_DOWNLOAD_MB_LIMIT = 5000;

const KEYS = ["name", "depth", "maxDownloadMB"] as const;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function readDepth(
  entry: Record<string, unknown>,
  label: string,
): number | undefined {
  if (!("depth" in entry)) {
    return undefined;
  }
  const depth = entry["depth"];
  if (typeof depth !== "number" || !Number.isSafeInteger(depth) || depth < 1) {
    throw new Error(`${label}: "depth" must be an integer of 1 or more`);
  }
  return depth;
}

function readCap(entry: Record<string, unknown>, label: string): number {
  if (!("maxDownloadMB" in entry)) {
    throw new Error(`${label}: missing key "maxDownloadMB"`);
  }
  const cap = entry["maxDownloadMB"];
  if (
    typeof cap !== "number" ||
    !Number.isSafeInteger(cap) ||
    cap < 1 ||
    cap > MAX_DOWNLOAD_MB_LIMIT
  ) {
    throw new Error(
      `${label}: "maxDownloadMB" must be an integer from 1 to ${String(MAX_DOWNLOAD_MB_LIMIT)}`,
    );
  }
  return cap;
}

function validateEntry(
  entry: unknown,
  position: number,
  corpora: readonly Corpus[],
  seenNames: Set<string>,
): HistoryCorpus {
  const label = `History corpus list entry ${String(position)}`;
  if (!isRecord(entry)) {
    throw new Error(`${label}: must be an object`);
  }
  for (const key of Object.keys(entry)) {
    if (!(KEYS as readonly string[]).includes(key)) {
      throw new Error(`${label}: unknown key "${key.slice(0, 64)}"`);
    }
  }
  const name = entry["name"];
  if (typeof name !== "string") {
    throw new Error(`${label}: "name" must be a string`);
  }
  const named = `${label} ("${name.slice(0, 64)}")`;
  const corpus = corpora.find((candidate) => candidate.name === name);
  if (corpus === undefined) {
    throw new Error(`${named}: "name" is not an entry in corpora.json`);
  }
  if (seenNames.has(name)) {
    throw new Error(`${named}: "name" must be unique, it is used twice`);
  }
  seenNames.add(name);
  const depth = readDepth(entry, named);
  const maxDownloadMB = readCap(entry, named);
  return Object.freeze({ corpus, depth, maxDownloadMB });
}

/** Parses and validates the JSON text of a history corpus list against the known corpora. */
export function parseHistoryCorpusList(
  text: string,
  corpora: readonly Corpus[],
): HistoryCorpus[] {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    throw new Error("History corpus list is not valid JSON");
  }
  if (!isRecord(data)) {
    throw new Error(
      "History corpus list must be an object with a corpora array",
    );
  }
  for (const key of Object.keys(data)) {
    if (key !== "corpora") {
      throw new Error(
        `History corpus list: unknown top-level key "${key.slice(0, 64)}"`,
      );
    }
  }
  const list = data["corpora"];
  if (!Array.isArray(list)) {
    throw new Error('History corpus list: "corpora" must be an array');
  }
  if (list.length === 0) {
    throw new Error('History corpus list: "corpora" must not be empty');
  }
  const seenNames = new Set<string>();
  const entries: unknown[] = list;
  return entries.map((entry, index) =>
    validateEntry(entry, index + 1, corpora, seenNames),
  );
}

/** Reads and validates the history corpus list, using corpora.json for the rest of each entry. */
export function loadHistoryCorpusList(
  historyPath: string,
  corporaPath: string,
): HistoryCorpus[] {
  const size = statSync(historyPath).size;
  if (size > MAX_HISTORY_CORPUS_LIST_BYTES) {
    throw new Error(
      `History corpus list ${historyPath} is larger than ${String(MAX_HISTORY_CORPUS_LIST_BYTES)} bytes`,
    );
  }
  const corpora = loadCorpusList(corporaPath);
  const text = readFileSync(historyPath, "utf8");
  try {
    return parseHistoryCorpusList(text, corpora);
  } catch (error) {
    const message = error instanceof Error ? error.message : "unknown error";
    throw new Error(`${historyPath}: ${message}`, { cause: error });
  }
}
