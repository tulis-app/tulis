import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { createCorpusCopy } from "../bench/corpus-copy.ts";
import { createGitRunner } from "../corpora/fetch-corpus.ts";
import {
  failIfTimedOut,
  listDocPages,
  prepareCopy,
  runRequired,
  runTulis,
  writePages,
} from "../snapshots/make-snapshot.ts";
import { resolvePageInside, samplePages } from "../snapshots/sample-pages.ts";
import type { SnapshotCorpus } from "../snapshots/snapshot-types.ts";
import { flagKey, lineLink, pickFlags } from "./pick-flags.ts";
import {
  EXAMPLES_PER_FLAG,
  FLAGS_PER_CORPUS,
  MAX_LINE_TEXT_CHARS,
  type CorpusSample,
  type SampleExample,
  SAMPLE_LEVELS,
  type SampleFlag,
  type SampleLevel,
  type ValueCount,
} from "./precision-types.ts";

export interface MakeSampleOptions {
  readonly corpus: SnapshotCorpus;
  /** The folder that holds the corpus clones (`.cache/corpora`). */
  readonly corporaDir: string;
  /** The corpus's url from corpora.json. */
  readonly repoUrl: string;
  /** Flags to pick. Default: FLAGS_PER_CORPUS. */
  readonly flags?: number;
  /** Check only this many pages (picked with samplePages). Default: all. */
  readonly pages?: number;
  /** Progress lines for the person running it. Never doc text. */
  readonly log?: (line: string) => void;
}

/** One flag as `tulis check --format json` gave it, once checked. */
interface RawFlag {
  readonly startLine: number;
  readonly startCol: number;
  readonly endLine: number;
  readonly endCol: number;
  readonly checkId: string;
  readonly name: string;
  readonly found: string;
  readonly expected: string;
  readonly confidence: number;
  readonly level: SampleLevel;
  readonly suggestion?: string;
  readonly counts: readonly ValueCount[];
  readonly evidence: readonly SampleExample[];
}

const PROGRESS_EVERY = 250;

function seconds(startedAt: number): string {
  return (Math.round((performance.now() - startedAt) / 100) / 10).toFixed(1);
}

function byText(a: string, b: string): number {
  if (a < b) {
    return -1;
  }
  return a > b ? 1 : 0;
}

/** A plain error that names the field, never its value (it may be doc text). */
class ShapeError extends Error {}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function field(parent: Record<string, unknown>, name: string): unknown {
  return Object.hasOwn(parent, name) ? parent[name] : undefined;
}

function recordAt(value: unknown, where: string): Record<string, unknown> {
  if (!isRecord(value)) {
    throw new ShapeError(`${where} is missing or not an object`);
  }
  return value;
}

function stringAt(
  parent: Record<string, unknown>,
  name: string,
  where: string,
): string {
  const value = field(parent, name);
  if (typeof value !== "string") {
    throw new ShapeError(`${where}.${name} is missing or not text`);
  }
  return value;
}

function numberAt(
  parent: Record<string, unknown>,
  name: string,
  where: string,
): number {
  const value = field(parent, name);
  if (typeof value !== "number" || !Number.isInteger(value) || value < 1) {
    throw new ShapeError(
      `${where}.${name} is missing or not a line or column number`,
    );
  }
  return value;
}

function confidenceAt(parent: Record<string, unknown>, where: string): number {
  const value = field(parent, "confidence");
  if (
    typeof value !== "number" ||
    !Number.isFinite(value) ||
    value < 0 ||
    value > 1
  ) {
    throw new ShapeError(
      `${where}.confidence is missing or not a number from 0 to 1`,
    );
  }
  return value;
}

function levelAt(parent: Record<string, unknown>, where: string): SampleLevel {
  const value = field(parent, "level");
  const level = SAMPLE_LEVELS.find((candidate) => candidate === value);
  if (level === undefined) {
    throw new ShapeError(`${where}.level is missing or not strong or hint`);
  }
  return level;
}

function countAt(value: unknown, where: string): number {
  if (typeof value !== "number" || !Number.isInteger(value) || value < 0) {
    throw new ShapeError(`${where} is not a number`);
  }
  return value;
}

function arrayAt(
  parent: Record<string, unknown>,
  name: string,
  where: string,
): unknown[] {
  const value = field(parent, name);
  if (!Array.isArray(value)) {
    throw new ShapeError(`${where}.${name} is missing or not a list`);
  }
  return value as unknown[];
}

function pointAt(range: Record<string, unknown>, name: string, where: string) {
  const point = recordAt(field(range, name), `${where}.range.${name}`);
  return {
    line: numberAt(point, "line", `${where}.range.${name}`),
    col: numberAt(point, "col", `${where}.range.${name}`),
  };
}

function countsOf(flag: Record<string, unknown>, where: string): ValueCount[] {
  const counts = recordAt(field(flag, "counts"), `${where}.counts`);
  const entries = Object.entries(counts).map(([value, docs]) => ({
    value,
    docs: countAt(docs, `${where}.counts`),
  }));
  return entries.sort((a, b) => b.docs - a.docs || byText(a.value, b.value));
}

function evidenceOf(
  flag: Record<string, unknown>,
  where: string,
): SampleExample[] {
  return arrayAt(flag, "evidence", where)
    .slice(0, EXAMPLES_PER_FLAG)
    .map((entry) => {
      const item = recordAt(entry, `${where}.evidence entry`);
      return {
        file: stringAt(item, "file", `${where}.evidence`),
        line: numberAt(item, "line", `${where}.evidence`),
        text: stringAt(item, "text", `${where}.evidence`),
      };
    });
}

function rawFlagOf(value: unknown, page: string, where: string): RawFlag {
  const flag = recordAt(value, where);
  if (stringAt(flag, "file", where) !== page) {
    throw new ShapeError(`${where}.file is not the page that was checked`);
  }
  const range = recordAt(field(flag, "range"), `${where}.range`);
  const start = pointAt(range, "start", where);
  const end = pointAt(range, "end", where);
  const suggestion = field(flag, "suggestion");
  if (suggestion !== undefined && typeof suggestion !== "string") {
    throw new ShapeError(`${where}.suggestion is not text`);
  }
  return {
    startLine: start.line,
    startCol: start.col,
    endLine: end.line,
    endCol: end.col,
    checkId: stringAt(flag, "checkId", where),
    name: stringAt(flag, "name", where),
    found: stringAt(flag, "found", where),
    expected: stringAt(flag, "expected", where),
    confidence: confidenceAt(flag, where),
    level: levelAt(flag, where),
    ...(suggestion === undefined ? {} : { suggestion }),
    counts: countsOf(flag, where),
    evidence: evidenceOf(flag, where),
  };
}

/**
 * Reads the flags out of one page's `tulis check --format json` result and
 * checks their shape. A page that was not checked has no flags. The message
 * names the corpus, the page and the field, never the JSON itself.
 */
export function parseCheckResult(
  corpus: string,
  page: string,
  json: unknown,
): RawFlag[] {
  try {
    const result = recordAt(json, "the result");
    // One page is checked at a time, so its entry is the only one.
    const [entry] = arrayAt(result, "pages", "the result");
    const checkedPage = recordAt(entry, "pages[0]");
    if (field(checkedPage, "checked") === false) {
      return [];
    }
    return arrayAt(checkedPage, "flags", "pages[0]").map((flag, index) =>
      rawFlagOf(flag, page, `flags[${String(index)}]`),
    );
  } catch (error) {
    if (error instanceof ShapeError) {
      throw new Error(
        `${corpus}: the check of ${page} gave a result this script could not read (${error.message}).`,
        { cause: error },
      );
    }
    throw error;
  }
}

/** Cuts text to the limit without splitting a surrogate pair. */
function cutText(text: string): string {
  if (text.length <= MAX_LINE_TEXT_CHARS) {
    return text;
  }
  let end = MAX_LINE_TEXT_CHARS;
  const last = text.charCodeAt(end - 1);
  if (last >= 0xd800 && last <= 0xdbff) {
    end -= 1;
  }
  return `${text.slice(0, end)}...`;
}

/**
 * The page's text on lines `startLine` to `endLine` (1-based, inclusive):
 * each line trimmed, joined with one space, trimmed, and cut. Lines past the
 * end of the page are simply absent.
 */
export function lineTextOf(
  pageText: string,
  startLine: number,
  endLine: number,
): string {
  const lines = pageText.split(/\r?\n/).slice(startLine - 1, endLine);
  return cutText(
    lines
      .map((line) => line.trim())
      .join(" ")
      .trim(),
  );
}

/**
 * Runs `tulis check` on one page of the copy and reads its flags. Exit codes 0
 * and 1 are normal; anything higher, a time-out or bad JSON fails with a
 * message that names the corpus and page, never doc text.
 */
export async function checkOnePage(
  corpusName: string,
  copyDir: string,
  page: string,
): Promise<RawFlag[]> {
  const run = await runTulis(copyDir, [
    "check",
    page,
    "--scope",
    "file",
    "--format",
    "json",
  ]);
  if (run.exitCode > 1) {
    throw new Error(
      `${corpusName}: tulis check of ${page} exited with code ${String(run.exitCode)}.`,
    );
  }
  failIfTimedOut(corpusName, run);
  let json: unknown;
  try {
    json = JSON.parse(run.stdout) as unknown;
  } catch (error) {
    throw new Error(
      `${corpusName}: the check of ${page} did not give valid JSON.`,
      { cause: error },
    );
  }
  return parseCheckResult(corpusName, page, json);
}

async function collectFlags(
  options: MakeSampleOptions,
  copyDir: string,
  commit: string,
  pages: readonly string[],
  log: (line: string) => void,
): Promise<{ flags: SampleFlag[]; pagesWithFlags: number }> {
  const { corpus } = options;
  const flags: SampleFlag[] = [];
  let pagesWithFlags = 0;
  for (const [index, page] of pages.entries()) {
    const raw = await checkOnePage(corpus.name, copyDir, page);
    if (raw.length > 0) {
      pagesWithFlags += 1;
      const pageText = await readFile(resolvePageInside(copyDir, page), "utf8");
      for (const flag of raw) {
        flags.push({
          key: flagKey({
            corpus: corpus.name,
            file: page,
            checkId: flag.checkId,
            startLine: flag.startLine,
            startCol: flag.startCol,
            endLine: flag.endLine,
            endCol: flag.endCol,
            found: flag.found,
          }),
          corpus: corpus.name,
          file: page,
          line: flag.startLine,
          checkId: flag.checkId,
          name: flag.name,
          lineText: lineTextOf(pageText, flag.startLine, flag.endLine),
          found: flag.found,
          expected: flag.expected,
          confidence: flag.confidence,
          level: flag.level,
          ...(flag.suggestion === undefined
            ? {}
            : { suggestion: flag.suggestion }),
          counts: flag.counts,
          examples: flag.evidence,
          link: lineLink(options.repoUrl, commit, page, flag.startLine),
        });
      }
    }
    const done = index + 1;
    if (done % PROGRESS_EVERY === 0 && done < pages.length) {
      log(
        `${corpus.name}: checked ${String(done)} of ${String(pages.length)} pages`,
      );
    }
  }
  return { flags, pagesWithFlags };
}

/**
 * Runs the real Tulis CLI on a throwaway copy of one corpus, checks every doc
 * page, and picks a fixed number of the flags it raised (the same ones every
 * run), each with the text a person needs to judge it.
 */
export async function makeCorpusSample(
  options: MakeSampleOptions,
): Promise<CorpusSample> {
  const { corpus } = options;
  const log = options.log ?? ((): void => undefined);
  const git = createGitRunner();
  const copy = await createCorpusCopy({
    corpusDir: join(options.corporaDir, corpus.name),
    configYaml: corpus.configYaml,
    runGit: git,
  });
  try {
    const commit = await prepareCopy(
      git,
      join(options.corporaDir, corpus.name),
      copy.dir,
    );
    const all = await listDocPages(git, copy.dir, corpus.docsPath);
    const pages =
      options.pages === undefined
        ? [...all].sort(byText)
        : samplePages(all, options.pages);
    await writePages(git, copy.dir, pages);
    log(
      `${corpus.name}: found ${String(all.length)} docs, checking ${String(pages.length)} pages`,
    );

    const startedAt = performance.now();
    await runRequired(corpus.name, copy.dir, ["index"]);
    log(`${corpus.name}: indexed in ${seconds(startedAt)} s`);

    const { flags: found, pagesWithFlags } = await collectFlags(
      options,
      copy.dir,
      commit,
      pages,
      log,
    );
    const picked = pickFlags(found, options.flags ?? FLAGS_PER_CORPUS);
    // Count distinct keys, the same flags pickFlags chooses from.
    const distinct = new Set(found.map((flag) => flag.key)).size;
    log(
      `${corpus.name}: ${String(distinct)} flags on ${String(pagesWithFlags)} pages, picked ${String(picked.length)}`,
    );
    return {
      info: {
        name: corpus.name,
        commit,
        docs: pages.length,
        flagsFound: distinct,
      },
      flags: picked,
    };
  } finally {
    await copy.remove();
  }
}
