import { isCheckId } from "../check-id.js";
import type { SourceRange } from "../markdown/ignored-ranges.js";
import { SourceLines } from "../markdown/source-lines.js";
import type { PreparedDoc } from "../prepare/prepare-doc.js";
import type { Extractor } from "./extractor.js";
import {
  MAX_EVIDENCE_LENGTH,
  MAX_OBSERVATIONS_PER_EXTRACTOR,
  MAX_OBSERVATION_VALUE_LENGTH,
  type Finding,
  type Observation,
} from "./observation.js";
import type { ExtractorRegistry } from "./registry.js";

export type ExtractionProblemKind = "threw" | "bad-finding" | "too-many";

export interface ExtractionProblem {
  readonly extractorId: string;
  readonly kind: ExtractionProblemKind;
  readonly count: number;
}

export interface ExtractionResult {
  readonly observations: readonly Observation[];
  readonly problems: readonly ExtractionProblem[];
}

function isHighSurrogate(code: number): boolean {
  return code >= 0xd800 && code <= 0xdbff;
}

function isLowSurrogate(code: number): boolean {
  return code >= 0xdc00 && code <= 0xdfff;
}

function hasControlCharacter(value: string): boolean {
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    if (code < 0x20 || code === 0x7f) {
      return true;
    }
  }
  return false;
}

/** Reads a returned value as a finding, or undefined when it has no shape. */
function readFinding(value: unknown): Finding | undefined {
  if (
    typeof value !== "object" ||
    value === null ||
    !("dimension" in value) ||
    !("value" in value) ||
    !("range" in value)
  ) {
    return undefined;
  }
  const { dimension, range } = value;
  const answer = value.value;
  if (
    typeof dimension !== "string" ||
    typeof answer !== "string" ||
    typeof range !== "object" ||
    range === null ||
    !("start" in range) ||
    !("end" in range)
  ) {
    return undefined;
  }
  const { start, end } = range;
  if (typeof start !== "number" || typeof end !== "number") {
    return undefined;
  }
  return { dimension, value: answer, range: { start, end } };
}

function isGoodFinding(
  extractorId: string,
  finding: Finding,
  sourceLength: number,
  unit: SourceRange | undefined,
): boolean {
  const { dimension, value, range } = finding;
  if (
    !isCheckId(dimension) ||
    dimension.split(".")[0] !== extractorId.split(".")[0]
  ) {
    return false;
  }
  if (
    value.length === 0 ||
    value.length > MAX_OBSERVATION_VALUE_LENGTH ||
    hasControlCharacter(value)
  ) {
    return false;
  }
  if (
    !Number.isInteger(range.start) ||
    !Number.isInteger(range.end) ||
    range.start < 0 ||
    range.start > range.end ||
    range.end > sourceLength
  ) {
    return false;
  }
  return (
    unit === undefined || (range.start >= unit.start && range.end <= unit.end)
  );
}

/** Collapsed characters that may sit before the match in cut evidence. */
const EVIDENCE_LEAD = 40;
/** A match that ends within this many collapsed characters needs no cut. */
const EVIDENCE_HEAD = 90;
const EVIDENCE_MARKER = "...";
/**
 * Most source characters one evidence call reads on its own, so a unit made
 * of huge whitespace runs costs the same per observation as any other.
 */
const EVIDENCE_READ_BUDGET = 4000;
/**
 * How far back from the match the cut start is searched for. Half the read
 * budget, so the read that follows the cut still reaches the match.
 */
const EVIDENCE_LOOK_BACK = EVIDENCE_READ_BUDGET / 2;

function isSpace(source: string, index: number): boolean {
  return source.charAt(index).trim() === "";
}

/**
 * The source index where the unit's collapsed text has EVIDENCE_HEAD + 1
 * characters before it (the unit end, or where the read budget ran out, when
 * the text is shorter), and the index of its first non-space character.
 */
function findHead(
  source: string,
  unit: SourceRange,
): { first: number; limit: number } {
  const stop = Math.min(unit.end, unit.start + EVIDENCE_READ_BUDGET);
  let first = unit.start;
  while (first < stop && isSpace(source, first)) {
    first += 1;
  }
  let count = 0;
  let index = first;
  while (index < stop) {
    if (!isSpace(source, index)) {
      if (count >= EVIDENCE_HEAD) {
        return { first, limit: index };
      }
      count += 1;
    } else if (!isSpace(source, index - 1)) {
      count += 1;
    }
    index += 1;
  }
  return { first, limit: index };
}

/**
 * Collapsed text read forward from `from`: whitespace runs become one space,
 * leading and trailing whitespace is dropped, at most `cap` characters, and a
 * surrogate pair is never split.
 */
function collapseForward(
  source: string,
  from: number,
  end: number,
  cap: number,
): string {
  const stop = Math.min(end, from + EVIDENCE_READ_BUDGET);
  let out = "";
  let pendingSpace = false;
  for (let index = from; index < stop; index += 1) {
    if (isSpace(source, index)) {
      pendingSpace = out !== "";
      continue;
    }
    const code = source.charCodeAt(index);
    const pair =
      isHighSurrogate(code) &&
      index + 1 < end &&
      isLowSurrogate(source.charCodeAt(index + 1));
    const need = (pendingSpace ? 1 : 0) + (pair ? 2 : 1);
    if (out.length + need > cap) {
      break;
    }
    out +=
      (pendingSpace ? " " : "") + source.slice(index, index + (pair ? 2 : 1));
    pendingSpace = false;
    if (pair) {
      index += 1;
    }
  }
  return out;
}

/**
 * Where cut evidence starts: about EVIDENCE_LEAD collapsed characters before
 * `rangeStart`, moved forward to the next word start unless that passes
 * `rangeStart`, and never inside a surrogate pair.
 */
function findCutStart(
  source: string,
  unit: SourceRange,
  rangeStart: number,
): number {
  let index = rangeStart;
  let count = 0;
  const floor = Math.max(unit.start, rangeStart - EVIDENCE_LOOK_BACK);
  while (index > floor && count < EVIDENCE_LEAD) {
    // A whitespace run counts once, at its right end.
    if (!isSpace(source, index - 1) || !isSpace(source, index)) {
      count += 1;
    }
    index -= 1;
  }
  if (
    index > unit.start &&
    isLowSurrogate(source.charCodeAt(index)) &&
    isHighSurrogate(source.charCodeAt(index - 1))
  ) {
    index += 1;
  }
  if (index > unit.start && !isSpace(source, index - 1)) {
    let next = index;
    while (next < rangeStart && !isSpace(source, next)) {
      next += 1;
    }
    while (next < rangeStart && isSpace(source, next)) {
      next += 1;
    }
    if (next <= rangeStart && isSpace(source, next - 1)) {
      index = next;
    }
  }
  return index;
}

/**
 * Evidence text for a unit of source: the unit's text with whitespace runs
 * collapsed and trimmed. A match that ends within its first 90 collapsed
 * characters keeps the start of the unit; a later one starts about 40
 * characters before it, behind "...". At most MAX_EVIDENCE_LENGTH characters
 * either way. `rangeEnd` is where the match ends (the start when unknown).
 * Reads a bounded stretch of the source, never the whole unit.
 */
export function evidenceFor(
  source: string,
  unit: SourceRange,
  rangeStart: number,
  rangeEnd: number = rangeStart,
): string {
  const head = findHead(source, unit);
  if (rangeEnd > head.limit) {
    const start = findCutStart(source, unit, rangeStart);
    if (start > head.first) {
      return (
        EVIDENCE_MARKER +
        collapseForward(
          source,
          start,
          unit.end,
          MAX_EVIDENCE_LENGTH - EVIDENCE_MARKER.length,
        )
      );
    }
  }
  return collapseForward(source, head.first, unit.end, MAX_EVIDENCE_LENGTH);
}

interface Outcome {
  readonly observations: Observation[];
  bad: number;
  tooMany: number;
}

function runOne(
  extractor: Extractor,
  doc: PreparedDoc,
  lines: SourceLines,
  outcome: Outcome,
): void {
  const source = doc.parsed.source;

  const accept = (returned: unknown, unit: SourceRange | undefined): void => {
    if (!Array.isArray(returned)) {
      throw new TypeError("An extractor did not return a list.");
    }
    const items: unknown[] = returned;
    for (const item of items) {
      const finding = readFinding(item);
      if (
        finding === undefined ||
        !isGoodFinding(extractor.id, finding, source.length, unit)
      ) {
        outcome.bad += 1;
        continue;
      }
      if (outcome.observations.length >= MAX_OBSERVATIONS_PER_EXTRACTOR) {
        outcome.tooMany += 1;
        continue;
      }
      const { range } = finding;
      outcome.observations.push({
        dimension: finding.dimension,
        value: finding.value,
        range: { start: range.start, end: range.end },
        line: lines.at(range.start).line,
        text: evidenceFor(source, unit ?? range, range.start, range.end),
      });
    }
  };

  if (extractor.scope === "document") {
    accept(extractor.extract(doc), undefined);
    return;
  }
  for (const block of doc.blocks) {
    if (
      extractor.blockKinds !== undefined &&
      !extractor.blockKinds.includes(block.kind)
    ) {
      continue;
    }
    const start = block.node.position?.start.offset;
    const end = block.node.position?.end.offset;
    if (start === undefined || end === undefined) {
      continue;
    }
    if (extractor.scope === "block") {
      accept(extractor.extract(block, { doc }), { start, end });
      continue;
    }
    for (const sentence of block.sentences) {
      accept(extractor.extract(sentence, { doc, block }), sentence.source);
    }
  }
}

function compareObservations(a: Observation, b: Observation): number {
  if (a.range.start !== b.range.start) {
    return a.range.start - b.range.start;
  }
  if (a.range.end !== b.range.end) {
    return a.range.end - b.range.end;
  }
  if (a.dimension !== b.dimension) {
    return a.dimension < b.dimension ? -1 : 1;
  }
  if (a.value !== b.value) {
    return a.value < b.value ? -1 : 1;
  }
  return 0;
}

/** Applies every registered extractor to a prepared doc. Plain data out. */
export function runExtractors(
  registry: ExtractorRegistry,
  doc: PreparedDoc,
): ExtractionResult {
  const lines = new SourceLines(doc.parsed.source);
  const observations: Observation[] = [];
  const problems: ExtractionProblem[] = [];

  for (const extractor of registry.extractors) {
    const outcome: Outcome = { observations: [], bad: 0, tooMany: 0 };
    try {
      runOne(extractor, doc, lines, outcome);
    } catch {
      // The error may hold doc text, so it is never kept.
      problems.push({ extractorId: extractor.id, kind: "threw", count: 1 });
      continue;
    }
    if (outcome.bad > 0) {
      problems.push({
        extractorId: extractor.id,
        kind: "bad-finding",
        count: outcome.bad,
      });
    }
    if (outcome.tooMany > 0) {
      problems.push({
        extractorId: extractor.id,
        kind: "too-many",
        count: outcome.tooMany,
      });
    }
    observations.push(...outcome.observations);
  }

  observations.sort(compareObservations);
  return { observations, problems };
}
