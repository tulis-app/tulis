import { randomBytes } from "node:crypto";
import { lstat, readFile, rename, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { LABELS } from "./precision-types.ts";
import type { Label, LabelFile, LabelledFlag } from "./precision-types.ts";
import { SNAPSHOT_CORPORA } from "../snapshots/snapshot-types.ts";

/**
 * The public answers file: each flag's key and the answer a person gave, with
 * no text from the docs. It is committed to the repo and read on other
 * people's clones, so reading it is strict.
 */

export const PUBLIC_LABELS_VERSION = 1;

/** Largest answers file read, in bytes. */
export const MAX_PUBLIC_LABELS_BYTES = 2 * 1024 * 1024;

/** Most answers one file may hold. */
export const MAX_PUBLIC_LABELS = 100_000;

const MAX_CORPORA = 50;
const KEY_PATTERN = /^[0-9a-f]{16}$/;
const COMMIT_PATTERN = /^[0-9a-f]{40}$/;
const ABOUT =
  "Answers for the Tulis precision sample: each flag's key and the answer a person gave. No text from the docs. Make the sample with pnpm precision:sample, then fill in these answers with pnpm precision:import.";

export interface PublicLabels {
  readonly corpora: readonly {
    readonly name: string;
    readonly commit: string;
  }[];
  /** Flag key to answer. */
  readonly labels: ReadonlyMap<string, Label>;
}

/** A problem with the answers file. The message is plain and safe to show. */
export class PublicLabelsError extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = "PublicLabelsError";
  }
}

// ----------------------------------------------------------------- building

/** Only labelled flags in `flags`; never `retired`, notes or any text. */
export function toPublicLabels(file: LabelFile): PublicLabels {
  const labels = new Map<string, Label>();
  for (const flag of file.flags) {
    if (flag.label !== undefined) {
      labels.set(flag.key, flag.label);
    }
  }
  return {
    corpora: file.corpora.map((corpus) => ({
      name: corpus.name,
      commit: corpus.commit,
    })),
    labels,
  };
}

/** The file text: two-space JSON, keys sorted, one newline at the end. */
export function renderPublicLabels(labels: PublicLabels): string {
  const sorted: Record<string, Label> = Object.create(null) as Record<
    string,
    Label
  >;
  const keys = [...labels.labels.keys()].sort();
  for (const key of keys) {
    const answer = labels.labels.get(key);
    if (answer !== undefined) {
      sorted[key] = answer;
    }
  }
  const value = {
    version: PUBLIC_LABELS_VERSION,
    about: ABOUT,
    corpora: labels.corpora.map((corpus) => ({
      name: corpus.name,
      commit: corpus.commit,
    })),
    labels: sorted,
  };
  return `${JSON.stringify(value, null, 2)}\n`;
}

// ------------------------------------------------------------------ parsing

type Data = Record<string, unknown>;

function isData(value: unknown): value is Data {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function problem(message: string): never {
  throw new PublicLabelsError(
    `The published answers have a problem: ${message}`,
  );
}

function exactFields(data: Data, allowed: readonly string[], where: string) {
  const keys = Object.keys(data);
  if (
    keys.length !== allowed.length ||
    !allowed.every((name) => Object.hasOwn(data, name))
  ) {
    problem(`${where} must have exactly these fields: ${allowed.join(", ")}.`);
  }
}

function isLabel(value: unknown): value is Label {
  return LABELS.some((label) => label === value);
}

function readCorpora(value: unknown): PublicLabels["corpora"] {
  if (!Array.isArray(value)) {
    return problem("corpora must be a list.");
  }
  if (value.length > MAX_CORPORA) {
    return problem(`corpora has more than ${String(MAX_CORPORA)} entries.`);
  }
  const valid = new Set(SNAPSHOT_CORPORA.map((corpus) => corpus.name));
  const seen = new Set<string>();
  const corpora: { name: string; commit: string }[] = [];
  for (const item of value as readonly unknown[]) {
    if (!isData(item)) {
      return problem("each corpus must be a set of fields.");
    }
    exactFields(item, ["name", "commit"], "each corpus");
    const name = item["name"];
    const commit = item["commit"];
    if (typeof name !== "string" || !valid.has(name)) {
      return problem("a corpus has a name that Tulis doesn't know.");
    }
    if (seen.has(name)) {
      return problem(`the corpus ${name} is listed twice.`);
    }
    seen.add(name);
    if (typeof commit !== "string" || !COMMIT_PATTERN.test(commit)) {
      return problem(
        `the commit for ${name} must be 40 lowercase hex characters.`,
      );
    }
    corpora.push({ name, commit });
  }
  return corpora;
}

function readLabels(value: unknown): ReadonlyMap<string, Label> {
  if (!isData(value)) {
    return problem("labels must be a set of fields.");
  }
  const keys = Object.keys(value);
  if (keys.length > MAX_PUBLIC_LABELS) {
    return problem(
      `labels has more than ${String(MAX_PUBLIC_LABELS)} entries, which is too many.`,
    );
  }
  const labels = new Map<string, Label>();
  for (const key of keys) {
    if (!KEY_PATTERN.test(key)) {
      return problem(
        "a label has a key that is not 16 lowercase hex characters.",
      );
    }
    const answer = value[key];
    if (!isLabel(answer)) {
      return problem(`the answer for ${key} must be right, wrong or unsure.`);
    }
    labels.set(key, answer);
  }
  return labels;
}

/** Strict: throws PublicLabelsError with a plain message on anything unexpected. */
export function parsePublicLabels(text: string): PublicLabels {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch (error) {
    throw new PublicLabelsError("The published answers are not valid JSON.", {
      cause: error,
    });
  }
  if (!isData(value)) {
    return problem("the file must be a set of fields.");
  }
  exactFields(value, ["version", "about", "corpora", "labels"], "the file");
  if (value["version"] !== PUBLIC_LABELS_VERSION) {
    return problem(`the version must be ${String(PUBLIC_LABELS_VERSION)}.`);
  }
  if (typeof value["about"] !== "string") {
    return problem("about must be text.");
  }
  return {
    corpora: readCorpora(value["corpora"]),
    labels: readLabels(value["labels"]),
  };
}

// ------------------------------------------------------------ files on disk

function isMissing(error: unknown): boolean {
  if (!(error instanceof Error)) {
    return false;
  }
  const code: unknown = Reflect.get(error, "code");
  return code === "ENOENT" || code === "ENOTDIR";
}

const NOT_PLAIN =
  "The published answers must be a plain file, not a link or a folder.";

/** lstat: plain file only (no link, no folder), size cap, then parse. Undefined when missing. */
export async function readPublicLabels(
  path: string,
): Promise<PublicLabels | undefined> {
  let info;
  try {
    info = await lstat(path);
  } catch (error) {
    if (isMissing(error)) {
      return undefined;
    }
    throw new PublicLabelsError("The published answers can't be read.", {
      cause: error,
    });
  }
  if (info.isSymbolicLink() || !info.isFile()) {
    throw new PublicLabelsError(NOT_PLAIN);
  }
  if (info.size > MAX_PUBLIC_LABELS_BYTES) {
    throw new PublicLabelsError(
      `The published answers are bigger than ${String(MAX_PUBLIC_LABELS_BYTES)} bytes, which is too big to read.`,
    );
  }
  let text;
  try {
    text = await readFile(path, "utf8");
  } catch (error) {
    throw new PublicLabelsError("The published answers can't be read.", {
      cause: error,
    });
  }
  return parsePublicLabels(text);
}

/** Refuses an existing link or folder; writes a temp file in the same folder, then renames. */
export async function writePublicLabels(
  path: string,
  labels: PublicLabels,
): Promise<void> {
  try {
    const info = await lstat(path);
    if (info.isSymbolicLink() || !info.isFile()) {
      throw new PublicLabelsError(NOT_PLAIN);
    }
  } catch (error) {
    if (!isMissing(error)) {
      if (error instanceof PublicLabelsError) {
        throw error;
      }
      throw new PublicLabelsError("The published answers can't be written.", {
        cause: error,
      });
    }
  }
  const temp = join(
    dirname(path),
    `.labels-${randomBytes(6).toString("hex")}.tmp`,
  );
  try {
    await writeFile(temp, renderPublicLabels(labels), {
      encoding: "utf8",
      flag: "wx",
    });
    await rename(temp, path);
  } catch (error) {
    await rm(temp, { force: true });
    throw new PublicLabelsError("The published answers can't be written.", {
      cause: error,
    });
  }
}

// ------------------------------------------------------------------ filling

export interface FillResult {
  readonly file: LabelFile;
  /** Empty labels given the published answer. */
  readonly filled: number;
  /** Already had the same answer. */
  readonly same: number;
  /** Already had a different answer; the existing one is kept. */
  readonly kept: number;
  /** Flags with no published answer. */
  readonly unanswered: number;
  /** Published answers that match no flag in `flags`. */
  readonly unused: number;
}

function checkCorpora(file: LabelFile, labels: PublicLabels): void {
  for (const corpus of file.corpora) {
    const published = labels.corpora.find((item) => item.name === corpus.name);
    if (published?.commit !== corpus.commit) {
      const theirs =
        published === undefined ? "none" : published.commit.slice(0, 7);
      throw new PublicLabelsError(
        `The sample's ${corpus.name} is at commit ${corpus.commit.slice(0, 7)}, but the published answers are for ${theirs}. Run pnpm corpora and make the sample again.`,
      );
    }
  }
}

/** Throws PublicLabelsError when a corpus in the file is missing from the answers or has another commit. */
export function fillLabels(file: LabelFile, labels: PublicLabels): FillResult {
  checkCorpora(file, labels);
  let filled = 0;
  let same = 0;
  let kept = 0;
  let unanswered = 0;
  const matched = new Set<string>();
  const flags: LabelledFlag[] = [];
  for (const flag of file.flags) {
    const answer = labels.labels.get(flag.key);
    if (answer === undefined) {
      unanswered += 1;
      flags.push(flag);
      continue;
    }
    matched.add(flag.key);
    if (flag.label === undefined) {
      filled += 1;
      flags.push({ ...flag, label: answer });
    } else {
      if (flag.label === answer) {
        same += 1;
      } else {
        kept += 1;
      }
      flags.push(flag);
    }
  }
  return {
    file: { ...file, flags },
    filled,
    same,
    kept,
    unanswered,
    unused: labels.labels.size - matched.size,
  };
}
