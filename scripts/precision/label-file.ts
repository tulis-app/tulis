import { randomBytes } from "node:crypto";
import { lstat, readFile, rename, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { YamlParseError, parseYaml } from "@tulis/pena";
import { stringify } from "yaml";
import {
  LABELS,
  LABEL_FILE_VERSION,
  MAX_LABEL_FILE_BYTES,
  SAMPLE_LEVELS,
} from "./precision-types.ts";
import type {
  Label,
  LabelFile,
  LabelledFlag,
  SampleCorpusInfo,
  SampleFlag,
  SampleExample,
  SampleLevel,
  ValueCount,
} from "./precision-types.ts";

/** A label file that can't be read or written. The message is plain and safe to show. */
export class LabelFileError extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = "LabelFileError";
  }
}

const MAX_ENTRIES = 10_000;
const MAX_STRING_CHARS = 2000;
const CONTROL_OR_FORMAT = /[\p{Cc}\p{Cf}]/gu;
const KEY_PATTERN = /^[0-9a-f]{16}$/;
const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

// ---------------------------------------------------------------- rendering

/** A double-quoted YAML string on one line, made by the yaml package. */
function quote(text: string): string {
  return stringify(text, {
    defaultStringType: "QUOTE_DOUBLE",
    lineWidth: 0,
  }).trimEnd();
}

function corpusLines(corpus: SampleCorpusInfo): string[] {
  return [
    `  - name: ${quote(corpus.name)}`,
    `    commit: ${quote(corpus.commit)}`,
    `    docs: ${String(corpus.docs)}`,
    `    flagsFound: ${String(corpus.flagsFound)}`,
  ];
}

function countLine(count: ValueCount): string {
  return `      - { value: ${quote(count.value)}, docs: ${String(count.docs)} }`;
}

function exampleLines(example: SampleExample): string[] {
  return [
    `      - file: ${quote(example.file)}`,
    `        line: ${String(example.line)}`,
    `        text: ${quote(example.text)}`,
  ];
}

function flagLines(flag: LabelledFlag): string[] {
  const lines = [
    "",
    `  - key: ${quote(flag.key)}`,
    `    corpus: ${quote(flag.corpus)}`,
    `    file: ${quote(flag.file)}`,
    `    line: ${String(flag.line)}`,
    `    link: ${quote(flag.link)}`,
    `    name: ${quote(flag.name)}`,
    `    checkId: ${quote(flag.checkId)}`,
    `    lineText: ${quote(flag.lineText)}`,
    `    found: ${quote(flag.found)}`,
    `    expected: ${quote(flag.expected)}`,
  ];
  if (flag.confidence !== undefined) {
    lines.push(`    confidence: ${String(flag.confidence)}`);
  }
  if (flag.level !== undefined) {
    lines.push(`    level: ${flag.level}`);
  }
  if (flag.suggestion !== undefined && flag.suggestion !== "") {
    lines.push(`    suggestion: ${quote(flag.suggestion)}`);
  }
  if (flag.counts.length === 0) {
    lines.push("    counts: []");
  } else {
    lines.push("    counts:", ...flag.counts.map(countLine));
  }
  if (flag.examples.length === 0) {
    lines.push("    examples: []");
  } else {
    lines.push("    examples:");
    for (const example of flag.examples) {
      lines.push(...exampleLines(example));
    }
  }
  lines.push(
    flag.label === undefined ? "    label:" : `    label: ${flag.label}`,
    flag.note === undefined ? "    note:" : `    note: ${quote(flag.note)}`,
  );
  return lines;
}

function flagListLines(name: string, flags: readonly LabelledFlag[]): string[] {
  if (flags.length === 0) {
    return [`${name}: []`];
  }
  return [`${name}:`, ...flags.flatMap(flagLines)];
}

/** Writes a label file as YAML text with guidance comments. */
export function renderLabelFile(file: LabelFile): string {
  const made = file.made.replace(CONTROL_OR_FORMAT, " ");
  const lines = [
    `# Tulis precision sample, made by pnpm precision:sample on ${made}.`,
    '# For each flag, write right, wrong or unsure after "label:".',
    "#   right: a writer on that team would want to be shown this.",
    "#   wrong: it's noise. The house style claim is wrong, this place is a fair exception, or the flag points at the wrong thing.",
    "#   unsure: you can't tell. It counts as neither.",
    "# Leave it empty to decide later. Making the sample again keeps your labels.",
    "# This file holds text from the docs. Never put it in the Tulis repo.",
    `version: ${String(file.version)}`,
    `made: ${quote(file.made)}`,
  ];
  if (file.corpora.length === 0) {
    lines.push("corpora: []");
  } else {
    lines.push("corpora:", ...file.corpora.flatMap(corpusLines));
  }
  lines.push(...flagListLines("flags", file.flags));
  lines.push(...flagListLines("retired", file.retired));
  return `${lines.join("\n")}\n`;
}

// ------------------------------------------------------------------ parsing

type Data = Record<string, unknown>;
type Path = readonly (string | number)[];

function isData(value: unknown): value is Data {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Reads an own property only, so `__proto__` and inherited names never leak in.
 * Defence in depth: the unknown-key check already refuses these names, and no
 * test can fail without this guard.
 */
function own(data: Data, key: string): unknown {
  return Object.hasOwn(data, key) ? data[key] : undefined;
}

/** Where a problem is, in words that name no doc text: flags[3].counts[0]. */
function describe(path: Path): string {
  let text = "";
  for (const part of path) {
    text +=
      typeof part === "number"
        ? `[${String(part + 1)}]`
        : `${text === "" ? "" : "."}${part}`;
  }
  return text === "" ? "the file" : text;
}

class Reader {
  readonly #lineOf: (path: Path) => number | undefined;

  constructor(lineOf: (path: Path) => number | undefined) {
    this.#lineOf = lineOf;
  }

  fail(path: Path, message: string, lineAt: Path = path): never {
    // Fall back to the nearest parent that has a line.
    let line: number | undefined;
    for (let end = lineAt.length; end >= 0 && line === undefined; end--) {
      line = this.#lineOf(lineAt.slice(0, end));
    }
    const where = line === undefined ? "" : ` on line ${String(line)}`;
    throw new LabelFileError(
      `The label file has a problem${where}: ${describe(path)} ${message}`,
    );
  }

  record(value: unknown, path: Path, allowed: readonly string[]): Data {
    if (!isData(value)) {
      return this.fail(path, "must be a set of fields");
    }
    for (const key of Object.keys(value)) {
      if (!allowed.includes(key)) {
        // Name the place, not the key: the key is the file's own text.
        return this.fail(path, "has a field that Tulis doesn't know", [
          ...path,
          key,
        ]);
      }
    }
    return value;
  }

  list(value: unknown, path: Path): readonly unknown[] {
    if (!Array.isArray(value)) {
      return this.fail(path, "must be a list");
    }
    if (value.length > MAX_ENTRIES) {
      return this.fail(
        path,
        `has more than ${String(MAX_ENTRIES)} entries, which is too many`,
      );
    }
    return value;
  }

  text(value: unknown, path: Path): string {
    if (typeof value !== "string") {
      return this.fail(path, "must be text");
    }
    if (value.length > MAX_STRING_CHARS) {
      return this.fail(
        path,
        `is longer than ${String(MAX_STRING_CHARS)} characters`,
      );
    }
    return value;
  }

  field(data: Data, key: string, path: Path): unknown {
    const value = own(data, key);
    if (value === undefined || value === null) {
      return this.fail([...path, key], "is missing");
    }
    return value;
  }

  string(data: Data, key: string, path: Path): string {
    return this.text(this.field(data, key, path), [...path, key]);
  }

  /** A whole number of at least `min`. */
  integer(data: Data, key: string, path: Path, min: number): number {
    const value = this.field(data, key, path);
    const where = [...path, key];
    if (typeof value !== "number" || !Number.isInteger(value)) {
      return this.fail(where, "must be a whole number");
    }
    if (value < min) {
      return this.fail(
        where,
        min === 0 ? "can't be negative" : "must be 1 or more",
      );
    }
    return value;
  }
}

function readCorpus(
  reader: Reader,
  value: unknown,
  path: Path,
): SampleCorpusInfo {
  const data = reader.record(value, path, [
    "name",
    "commit",
    "docs",
    "flagsFound",
  ]);
  return {
    name: reader.string(data, "name", path),
    commit: reader.string(data, "commit", path),
    docs: reader.integer(data, "docs", path, 0),
    flagsFound: reader.integer(data, "flagsFound", path, 0),
  };
}

function readCount(reader: Reader, value: unknown, path: Path): ValueCount {
  const data = reader.record(value, path, ["value", "docs"]);
  return {
    value: reader.string(data, "value", path),
    docs: reader.integer(data, "docs", path, 1),
  };
}

function readExample(
  reader: Reader,
  value: unknown,
  path: Path,
): SampleExample {
  const data = reader.record(value, path, ["file", "line", "text"]);
  return {
    file: reader.string(data, "file", path),
    line: reader.integer(data, "line", path, 1),
    text: reader.string(data, "text", path),
  };
}

function readLabel(reader: Reader, data: Data, path: Path): Label | undefined {
  const value = own(data, "label");
  if (value === undefined || value === null) {
    return undefined;
  }
  const where = [...path, "label"];
  const text = reader.text(value, where).trim().toLowerCase();
  if (text === "") {
    return undefined;
  }
  const label = LABELS.find((candidate) => candidate === text);
  if (label === undefined) {
    return reader.fail(where, "must be right, wrong or unsure");
  }
  return label;
}

function readConfidence(
  reader: Reader,
  data: Data,
  path: Path,
): number | undefined {
  const value = own(data, "confidence");
  if (value === undefined || value === null) {
    return undefined;
  }
  if (typeof value !== "number" || !Number.isFinite(value)) {
    return reader.fail([...path, "confidence"], "must be a number");
  }
  if (value < 0 || value > 1) {
    return reader.fail([...path, "confidence"], "must be from 0 to 1");
  }
  return value;
}

function readLevel(
  reader: Reader,
  data: Data,
  path: Path,
): SampleLevel | undefined {
  const value = own(data, "level");
  if (value === undefined || value === null) {
    return undefined;
  }
  const level = SAMPLE_LEVELS.find((candidate) => candidate === value);
  if (level === undefined) {
    return reader.fail([...path, "level"], "must be strong or hint");
  }
  return level;
}

function readNote(reader: Reader, data: Data, path: Path): string | undefined {
  const value = own(data, "note");
  if (value === undefined || value === null) {
    return undefined;
  }
  const note = reader.text(value, [...path, "note"]);
  return note.trim() === "" ? undefined : note;
}

const FLAG_FIELDS = [
  "key",
  "corpus",
  "file",
  "line",
  "link",
  "name",
  "checkId",
  "lineText",
  "found",
  "expected",
  "confidence",
  "level",
  "suggestion",
  "counts",
  "examples",
  "label",
  "note",
];

function readFlag(reader: Reader, value: unknown, path: Path): LabelledFlag {
  const data = reader.record(value, path, FLAG_FIELDS);
  const key = reader.string(data, "key", path);
  if (!KEY_PATTERN.test(key)) {
    reader.fail([...path, "key"], "must be 16 lowercase hex characters");
  }
  const countsPath = [...path, "counts"];
  const counts = reader
    .list(reader.field(data, "counts", path), countsPath)
    .map((item, index) => readCount(reader, item, [...countsPath, index]));
  const examplesPath = [...path, "examples"];
  const examples = reader
    .list(reader.field(data, "examples", path), examplesPath)
    .map((item, index) => readExample(reader, item, [...examplesPath, index]));
  const suggestionValue = own(data, "suggestion");
  const suggestion =
    suggestionValue === undefined || suggestionValue === null
      ? ""
      : reader.text(suggestionValue, [...path, "suggestion"]);
  const confidence = readConfidence(reader, data, path);
  const level = readLevel(reader, data, path);
  const label = readLabel(reader, data, path);
  const note = readNote(reader, data, path);
  return {
    key,
    corpus: reader.string(data, "corpus", path),
    file: reader.string(data, "file", path),
    line: reader.integer(data, "line", path, 1),
    link: reader.string(data, "link", path),
    name: reader.string(data, "name", path),
    checkId: reader.string(data, "checkId", path),
    lineText: reader.string(data, "lineText", path),
    found: reader.string(data, "found", path),
    expected: reader.string(data, "expected", path),
    ...(confidence === undefined ? {} : { confidence }),
    ...(level === undefined ? {} : { level }),
    ...(suggestion === "" ? {} : { suggestion }),
    counts,
    examples,
    ...(label === undefined ? {} : { label }),
    ...(note === undefined ? {} : { note }),
  };
}

function readFlagList(
  reader: Reader,
  data: Data,
  name: string,
  picked: boolean,
  corpusNames: ReadonlySet<string>,
): LabelledFlag[] {
  const path = [name];
  const items = reader.list(reader.field(data, name, []), path);
  const seen = new Set<string>();
  return items.map((item, index) => {
    const flag = readFlag(reader, item, [name, index]);
    // Picked flags are scored, so each needs a listed corpus and its own key.
    // Retired flags are only kept, so they may repeat and name any corpus.
    if (picked) {
      if (!corpusNames.has(flag.corpus)) {
        reader.fail([name, index, "corpus"], "is not listed under corpora");
      }
      if (seen.has(flag.key)) {
        reader.fail([name, index, "key"], "is used by an earlier flag too");
      }
      seen.add(flag.key);
    }
    return flag;
  });
}

/** Reads label file text. Throws LabelFileError, with the YAML line, when it isn't right. */
export function parseLabelFile(text: string): LabelFile {
  let parsed;
  try {
    parsed = parseYaml(text, { maxBytes: MAX_LABEL_FILE_BYTES });
  } catch (error) {
    if (error instanceof YamlParseError) {
      const where =
        error.line === undefined ? "" : ` on line ${String(error.line)}`;
      throw new LabelFileError(
        `The label file is not valid YAML${where}: ${error.reason}.`,
        { cause: error },
      );
    }
    throw error;
  }
  const reader = new Reader(parsed.lineOf);
  const data = reader.record(
    parsed.value,
    [],
    ["version", "made", "corpora", "flags", "retired"],
  );
  if (own(data, "version") !== LABEL_FILE_VERSION) {
    reader.fail(
      ["version"],
      `must be ${String(LABEL_FILE_VERSION)}. This file was made by a different version of Tulis`,
    );
  }
  const made = reader.string(data, "made", []);
  if (!DATE_PATTERN.test(made)) {
    reader.fail(["made"], "must be a date like 2026-12-10");
  }
  const corpora = reader
    .list(reader.field(data, "corpora", []), ["corpora"])
    .map((item, index) => readCorpus(reader, item, ["corpora", index]));
  const corpusNames = new Set(corpora.map((corpus) => corpus.name));
  return {
    version: LABEL_FILE_VERSION,
    made,
    corpora,
    flags: readFlagList(reader, data, "flags", true, corpusNames),
    retired: readFlagList(reader, data, "retired", false, corpusNames),
  };
}

// ------------------------------------------------------------ reading, writing

function isMissing(error: unknown): boolean {
  return error instanceof Error && Reflect.get(error, "code") === "ENOENT";
}

/** Reads a label file. Returns undefined when there is none. Refuses links and big files. */
export async function readLabelFile(
  path: string,
): Promise<LabelFile | undefined> {
  let info;
  try {
    info = await lstat(path);
  } catch (error) {
    if (isMissing(error)) {
      return undefined;
    }
    throw new LabelFileError("The label file can't be read.", {
      cause: error,
    });
  }
  if (info.isSymbolicLink() || !info.isFile()) {
    throw new LabelFileError(
      "The label file must be a plain file, not a link or a folder.",
    );
  }
  if (info.size > MAX_LABEL_FILE_BYTES) {
    throw new LabelFileError(
      `The label file is bigger than ${String(MAX_LABEL_FILE_BYTES)} bytes, which is too big to read.`,
    );
  }
  let text;
  try {
    text = await readFile(path, "utf8");
  } catch (error) {
    throw new LabelFileError("The label file can't be read.", {
      cause: error,
    });
  }
  return parseLabelFile(text);
}

/** Writes a label file through a temp file in the same folder, then renames it into place. */
export async function writeLabelFile(
  path: string,
  file: LabelFile,
): Promise<void> {
  try {
    const info = await lstat(path);
    if (info.isSymbolicLink() || !info.isFile()) {
      throw new LabelFileError(
        "The label file must be a plain file, not a link or a folder.",
      );
    }
  } catch (error) {
    if (!isMissing(error)) {
      if (error instanceof LabelFileError) {
        throw error;
      }
      throw new LabelFileError("The label file can't be written.", {
        cause: error,
      });
    }
  }
  const temp = join(
    dirname(path),
    `.precision-${randomBytes(6).toString("hex")}.tmp`,
  );
  try {
    await writeFile(temp, renderLabelFile(file), {
      encoding: "utf8",
      flag: "wx",
    });
    await rename(temp, path);
  } catch (error) {
    await rm(temp, { force: true });
    throw new LabelFileError("The label file can't be written.", {
      cause: error,
    });
  }
}

// ------------------------------------------------------------------ merging

export interface MergeResult {
  readonly file: LabelFile;
  /** Fresh flags that got a label or note from the earlier file. */
  readonly kept: number;
  /** Earlier answered flags that are no longer picked. */
  readonly retired: number;
}

function hasAnswer(flag: LabelledFlag): boolean {
  return flag.label !== undefined || flag.note !== undefined;
}

/** The flag without its answer, listing the fields so no undefined-valued keys appear. */
function withoutAnswer(flag: LabelledFlag): SampleFlag {
  return {
    key: flag.key,
    corpus: flag.corpus,
    file: flag.file,
    line: flag.line,
    checkId: flag.checkId,
    name: flag.name,
    lineText: flag.lineText,
    found: flag.found,
    expected: flag.expected,
    ...(flag.confidence === undefined ? {} : { confidence: flag.confidence }),
    ...(flag.level === undefined ? {} : { level: flag.level }),
    ...(flag.suggestion === undefined ? {} : { suggestion: flag.suggestion }),
    counts: flag.counts,
    examples: flag.examples,
    link: flag.link,
  };
}

function withAnswer(flag: LabelledFlag, from: LabelledFlag): LabelledFlag {
  const { label, note } = from;
  return {
    ...withoutAnswer(flag),
    ...(label === undefined ? {} : { label }),
    ...(note === undefined ? {} : { note }),
  };
}

/** Brings the answers of an earlier label file into a fresh one. */
export function mergeLabels(
  fresh: LabelFile,
  previous: LabelFile | undefined,
): MergeResult {
  // Answered flags by key; `flags` come after `retired`, so they win.
  const answered = new Map<string, LabelledFlag>();
  if (previous !== undefined) {
    for (const flag of [...previous.retired, ...previous.flags]) {
      if (hasAnswer(flag)) {
        answered.set(flag.key, flag);
      }
    }
  }
  const freshKeys = new Set(fresh.flags.map((flag) => flag.key));
  let kept = 0;
  const flags = fresh.flags.map((flag) => {
    const earlier = answered.get(flag.key);
    const merged = earlier === undefined ? flag : withAnswer(flag, earlier);
    if (hasAnswer(merged)) {
      kept++;
    }
    return merged;
  });
  const retired = [...answered.values()]
    .filter((flag) => !freshKeys.has(flag.key))
    .sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
  return {
    file: {
      version: fresh.version,
      made: fresh.made,
      corpora: fresh.corpora,
      flags,
      retired,
    },
    kept,
    retired: retired.length,
  };
}
