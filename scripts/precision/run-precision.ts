import { mkdir, realpath } from "node:fs/promises";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { mergeLabels, readLabelFile, writeLabelFile } from "./label-file.ts";
import type { MakeSampleOptions } from "./make-sample.ts";
import { FLAGS_PER_CORPUS } from "./precision-types.ts";
import {
  fillLabels,
  readPublicLabels,
  toPublicLabels,
  writePublicLabels,
} from "./public-labels.ts";
import type { FillResult } from "./public-labels.ts";
import type {
  CorpusSample,
  LabelFile,
  LabelledFlag,
  SampleCorpusInfo,
} from "./precision-types.ts";
import {
  cutoffTable,
  renderCutoffs,
  renderScore,
  scoreLabels,
} from "./score.ts";
import { SNAPSHOT_CORPORA } from "../snapshots/snapshot-types.ts";
import type { SnapshotCorpus } from "../snapshots/snapshot-types.ts";

export type ParsedArgs =
  | {
      readonly ok: true;
      readonly command: "sample";
      readonly file: string;
      readonly corpora: readonly SnapshotCorpus[];
      readonly flags: number;
      readonly pages?: number;
    }
  | {
      readonly ok: true;
      readonly command: "score";
      readonly file: string;
      /** Also print what precision would be if low-score flags were hidden. */
      readonly cutoffs?: true;
    }
  | { readonly ok: true; readonly command: "export"; readonly file: string }
  | { readonly ok: true; readonly command: "import"; readonly file: string }
  | { readonly ok: false; readonly message: string };

export interface RunPrecisionOptions {
  readonly args: Exclude<ParsedArgs, { ok: false }>;
  /** The Tulis repo root. */
  readonly repoRoot: string;
  /** `<repoRoot>/.cache/corpora`. */
  readonly corporaDir: string;
  /** Corpus name to url, from corpora.json. */
  readonly corpusUrls: ReadonlyMap<string, string>;
  readonly makeSample: (options: MakeSampleOptions) => Promise<CorpusSample>;
  readonly today: () => Date;
  /** Standard output. */
  readonly print: (line: string) => void;
  /** Standard error. */
  readonly printError: (line: string) => void;
}

export const USAGE = [
  "Usage: pnpm precision:sample <label file> [--corpus <name>]... [--flags <n>] [--pages <n>]",
  "       pnpm precision:score <label file> [--cutoffs]",
  "       pnpm precision:export <label file>",
  "       pnpm precision:import <label file>",
].join("\n");

const MAX_COUNT = 10_000;
const WHOLE_NUMBER = /^\d{1,5}$/;

function readCount(text: string | undefined): number | undefined {
  if (text === undefined || !WHOLE_NUMBER.test(text)) {
    return undefined;
  }
  const value = Number(text);
  return value >= 1 && value <= MAX_COUNT ? value : undefined;
}

/** Reads the command line (without `node` and the script path). */
export function parseArgs(argv: readonly string[]): ParsedArgs {
  const usage = { ok: false, message: USAGE } as const;
  const command = argv[0];
  const file = argv[1];
  if (
    (command !== "sample" &&
      command !== "score" &&
      command !== "export" &&
      command !== "import") ||
    file === undefined ||
    file === "" ||
    file.startsWith("--")
  ) {
    return usage;
  }
  const rest = argv.slice(2);
  if (command === "score") {
    if (rest.length === 0) {
      return { ok: true, command, file };
    }
    return rest.length === 1 && rest[0] === "--cutoffs"
      ? { ok: true, command, file, cutoffs: true }
      : usage;
  }
  if (command !== "sample") {
    return rest.length === 0 ? { ok: true, command, file } : usage;
  }
  const names = new Set<string>();
  let flags = FLAGS_PER_CORPUS;
  let pages: number | undefined;
  for (let index = 0; index < rest.length; index += 1) {
    const option = rest[index];
    index += 1;
    const value = rest[index];
    if (option === "--corpus") {
      const name = value ?? "";
      if (!SNAPSHOT_CORPORA.some((corpus) => corpus.name === name)) {
        const valid = SNAPSHOT_CORPORA.map((corpus) => corpus.name).join(", ");
        return { ok: false, message: `Unknown corpus. Valid names: ${valid}` };
      }
      names.add(name);
    } else if (option === "--flags" || option === "--pages") {
      const count = readCount(value);
      if (count === undefined) {
        return {
          ok: false,
          message: `${option} must be a whole number from 1 to ${String(MAX_COUNT)}.`,
        };
      }
      if (option === "--flags") {
        flags = count;
      } else {
        pages = count;
      }
    } else {
      return usage;
    }
  }
  const corpora =
    names.size === 0
      ? SNAPSHOT_CORPORA
      : SNAPSHOT_CORPORA.filter((corpus) => names.has(corpus.name));
  return {
    ok: true,
    command,
    file,
    corpora,
    flags,
    ...(pages === undefined ? {} : { pages }),
  };
}

function isMissing(error: unknown): boolean {
  if (!(error instanceof Error)) {
    return false;
  }
  const code: unknown = Reflect.get(error, "code");
  return code === "ENOENT" || code === "ENOTDIR";
}

/** The path with every link in its existing part resolved; missing parts are kept as typed. */
async function resolveThroughLinks(path: string): Promise<string> {
  const tail: string[] = [];
  let current = path;
  for (;;) {
    try {
      return join(await realpath(current), ...tail.reverse());
    } catch (error) {
      const parent = dirname(current);
      if (!isMissing(error) || parent === current) {
        throw error;
      }
      tail.push(current.slice(parent.length).replace(/^[\\/]+/, ""));
      current = parent;
    }
  }
}

/**
 * macOS and Windows file systems ignore case by default. Defence in depth:
 * `realpath` already gives the real case for the part of the path that exists
 * on those systems, so no test fails without this. It covers a system whose
 * `realpath` keeps the case as typed.
 */
function foldCase(path: string): string {
  return process.platform === "darwin" || process.platform === "win32"
    ? path.toLowerCase()
    : path;
}

/** Throws a plain Error when `path` is inside `repoRoot` (or is the root). */
export async function assertOutsideRepo(
  path: string,
  repoRoot: string,
): Promise<void> {
  const target = foldCase(await resolveThroughLinks(resolve(path)));
  const root = foldCase(await realpath(repoRoot));
  const difference = relative(root, target);
  const inside =
    difference === "" ||
    (difference !== ".." &&
      !difference.startsWith(`..${sep}`) &&
      !isAbsolute(difference));
  if (inside) {
    throw new Error(
      `The label file holds text from the docs, so it must be outside the Tulis repo. Choose a path outside ${repoRoot}.`,
    );
  }
}

const PUBLIC_LABELS_PATH = "scripts/precision/labels.json";

function noLabelFile(typed: string): string {
  return `No label file at ${typed}. Make one with pnpm precision:sample first.`;
}

function plural(count: number, one: string, many: string): string {
  return `${String(count)} ${count === 1 ? one : many}`;
}

function dateOf(date: Date): string {
  return date.toISOString().slice(0, 10);
}

/** What to keep from the earlier file for a corpus this run didn't redo. */
function carriedOver(
  previous: LabelFile | undefined,
  name: string,
): { info: SampleCorpusInfo; flags: LabelledFlag[] } | undefined {
  const info = previous?.corpora.find((corpus) => corpus.name === name);
  if (previous === undefined || info === undefined) {
    return undefined;
  }
  return {
    info,
    flags: previous.flags.filter((flag) => flag.corpus === name),
  };
}

async function runSample(
  options: RunPrecisionOptions,
  args: Extract<ParsedArgs, { command: "sample" }>,
  file: string,
): Promise<void> {
  const { print } = options;
  const previous = await readLabelFile(file);
  const chosen = new Set(args.corpora.map((corpus) => corpus.name));
  const corpora: SampleCorpusInfo[] = [];
  const flags: LabelledFlag[] = [];
  for (const corpus of SNAPSHOT_CORPORA) {
    if (!chosen.has(corpus.name)) {
      const kept = carriedOver(previous, corpus.name);
      if (kept !== undefined) {
        corpora.push(kept.info);
        flags.push(...kept.flags);
      }
      continue;
    }
    const repoUrl = options.corpusUrls.get(corpus.name);
    if (repoUrl === undefined) {
      throw new Error(`corpora.json has no entry for ${corpus.name}.`);
    }
    const sample = await options.makeSample({
      corpus,
      corporaDir: options.corporaDir,
      repoUrl,
      flags: args.flags,
      ...(args.pages === undefined ? {} : { pages: args.pages }),
      log: print,
    });
    corpora.push(sample.info);
    flags.push(...sample.flags);
  }
  const fresh: LabelFile = {
    version: 1,
    made: dateOf(options.today()),
    corpora,
    flags,
    retired: [],
  };
  const merged = mergeLabels(fresh, previous);
  await mkdir(dirname(file), { recursive: true });
  await writeLabelFile(file, merged.file);
  print(
    `Wrote ${plural(flags.length, "flag", "flags")} from ${plural(corpora.length, "corpus", "corpora")} to ${args.file}.`,
  );
  print(
    `Kept ${plural(merged.kept, "label", "labels")} from the earlier file.`,
  );
  if (merged.retired === 1) {
    print(
      '1 labelled flag is no longer picked; it is kept under "retired" and not scored.',
    );
  } else if (merged.retired > 1) {
    print(
      `${String(merged.retired)} labelled flags are no longer picked; they are kept under "retired" and not scored.`,
    );
  }
}

async function runScore(
  options: RunPrecisionOptions,
  args: Extract<ParsedArgs, { command: "score" }>,
  file: string,
): Promise<number> {
  const labels = await readLabelFile(file);
  if (labels === undefined) {
    options.print(noLabelFile(args.file));
    return 2;
  }
  const text = renderScore(scoreLabels(labels));
  for (const line of text.replace(/\n$/, "").split("\n")) {
    options.print(line);
  }
  if (args.cutoffs === true) {
    options.print("");
    const table = renderCutoffs(cutoffTable(labels));
    for (const line of table.replace(/\n$/, "").split("\n")) {
      options.print(line);
    }
  }
  return 0;
}

async function runExport(
  options: RunPrecisionOptions,
  args: Extract<ParsedArgs, { command: "export" }>,
  file: string,
): Promise<number> {
  const labels = await readLabelFile(file);
  if (labels === undefined) {
    options.print(noLabelFile(args.file));
    return 2;
  }
  const published = toPublicLabels(labels);
  const target = join(options.repoRoot, ...PUBLIC_LABELS_PATH.split("/"));
  await writePublicLabels(target, published);
  const answers = [...published.labels.values()];
  const count = (answer: string): number =>
    answers.filter((item) => item === answer).length;
  options.print(
    `Wrote ${plural(answers.length, "answer", "answers")} to ${PUBLIC_LABELS_PATH} (${String(count("right"))} right, ${String(count("wrong"))} wrong, ${String(count("unsure"))} not sure).`,
  );
  options.print(
    "The file holds flag keys and answers only, no text from the docs.",
  );
  return 0;
}

/** The lines that follow "Filled in ...", only those that apply. */
export function importSummary(result: FillResult): string[] {
  const { same, kept, unanswered, unused } = result;
  const lines: string[] = [];
  if (same > 0) {
    lines.push(`${plural(same, "flag", "flags")} already had the same answer.`);
  }
  if (kept > 0) {
    lines.push(
      kept === 1
        ? "1 flag already had a different answer; yours is kept."
        : `${String(kept)} flags already had a different answer; yours are kept.`,
    );
  }
  if (unanswered === 0) {
    lines.push("Every flag in the sample has a published answer.");
  } else {
    lines.push(
      unanswered === 1
        ? "1 flag in the sample has no published answer."
        : `${String(unanswered)} flags in the sample have no published answer.`,
    );
  }
  if (unused > 0) {
    lines.push(
      unused === 1
        ? "1 published answer matches no flag in the sample."
        : `${String(unused)} published answers match no flag in the sample.`,
    );
  }
  return lines;
}

async function runImport(
  options: RunPrecisionOptions,
  args: Extract<ParsedArgs, { command: "import" }>,
  file: string,
): Promise<number> {
  const labels = await readLabelFile(file);
  if (labels === undefined) {
    options.print(noLabelFile(args.file));
    return 2;
  }
  const published = await readPublicLabels(
    join(options.repoRoot, ...PUBLIC_LABELS_PATH.split("/")),
  );
  if (published === undefined) {
    options.print(`No published answers at ${PUBLIC_LABELS_PATH}.`);
    return 2;
  }
  const result = fillLabels(labels, published);
  await writeLabelFile(file, result.file);
  options.print(
    `Filled in ${plural(result.filled, "answer", "answers")} from ${PUBLIC_LABELS_PATH}.`,
  );
  for (const line of importSummary(result)) {
    options.print(line);
  }
  options.print(`Next: pnpm precision:score ${args.file}`);
  return 0;
}

function firstLine(error: unknown): string {
  const message = error instanceof Error ? error.message : "unknown error";
  return message.split(/\r?\n/, 1)[0] ?? "unknown error";
}

/** Returns the exit code: 0 done, 2 an error. A relative file is taken from the repo root. */
export async function runPrecision(
  options: RunPrecisionOptions,
): Promise<number> {
  const { args } = options;
  const file = resolve(options.repoRoot, args.file);
  try {
    if (args.command === "score") {
      return await runScore(options, args, file);
    }
    if (args.command === "export") {
      return await runExport(options, args, file);
    }
    await assertOutsideRepo(file, options.repoRoot);
    if (args.command === "import") {
      return await runImport(options, args, file);
    }
    await runSample(options, args, file);
    return 0;
  } catch (error) {
    options.printError(`Precision failed: ${firstLine(error)}`);
    return 2;
  }
}
