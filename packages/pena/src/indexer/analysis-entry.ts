import { isCheckId } from "../check-id.js";
import { createBuiltInExtractors } from "../extract/built-in-extractors.js";
import {
  MAX_EVIDENCE_LENGTH,
  MAX_OBSERVATIONS_PER_EXTRACTOR,
  MAX_OBSERVATION_VALUE_LENGTH,
  type Observation,
} from "../extract/observation.js";
import type { ExtractionProblem } from "../extract/run-extractors.js";
import {
  MAX_DOC_WORD_KEYS,
  isMarkedForm,
  MAX_PROPER_NOUN_KEY_LENGTH,
  properNounKey,
} from "../headings/proper-nouns.js";
import {
  MAX_FRONTMATTER_FIELDS,
  MAX_FRONTMATTER_VALUE_LENGTH,
} from "../markdown/frontmatter-data.js";
import type { MarkdownSyntax } from "../markdown/parse-markdown.js";
import type { PrepareSkipReason } from "../prepare/prepare-doc.js";
import {
  MAX_TEMPLATES_PER_DOC,
  MAX_TEMPLATE_LENGTH,
  type StoredTemplate,
} from "../templates/template-types.js";
import {
  MAX_TITLE_HEADING_KEYS,
  type AnalysedDoc,
  type DocAnalysis,
  type SkippedAnalysis,
  type StoredFrontmatter,
  type TitleHeading,
  type WordCaseEntry,
  type WordFormEntry,
} from "./doc-analysis.js";

const BUILT_IN_EXTRACTOR_COUNT = createBuiltInExtractors({
  groups: [],
}).length;

/** Total observations one stored analysis may hold. */
export const MAX_STORED_OBSERVATIONS =
  MAX_OBSERVATIONS_PER_EXTRACTOR * BUILT_IN_EXTRACTOR_COUNT;

const PROBLEM_KINDS: readonly string[] = ["threw", "bad-finding", "too-many"];
const MAX_STORED_PROBLEMS = BUILT_IN_EXTRACTOR_COUNT * PROBLEM_KINDS.length;
const STORABLE_SKIP_REASONS: readonly string[] = [
  "invalid-mdx",
  "too-deep",
  "non-english",
  "preparation-error",
] satisfies readonly Exclude<PrepareSkipReason, "time-limit">[];
const MAX_SKIP_MESSAGE_LENGTH = 500;
const TITLE_DIMENSIONS: readonly string[] = [
  "heading.case.h1",
  "heading.case.h2plus",
];

type Plain = Readonly<Record<string, unknown>>;

/** An object from JSON.parse: not null, not an array, no odd prototype. */
function asPlain(value: unknown): Plain | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return undefined;
  }
  const proto: unknown = Object.getPrototypeOf(value);
  if (proto !== Object.prototype && proto !== null) {
    return undefined;
  }
  return value as Plain;
}

/** True when the own keys are exactly `required` plus any of `optional`. */
function hasKeys(
  obj: Plain,
  required: readonly string[],
  optional: readonly string[] = [],
): boolean {
  const keys = Object.keys(obj);
  let found = 0;
  for (const key of keys) {
    if (required.includes(key)) {
      found += 1;
    } else if (!optional.includes(key)) {
      return false;
    }
  }
  return found === required.length;
}

function field(obj: Plain, key: string): unknown {
  return Object.hasOwn(obj, key) ? obj[key] : undefined;
}

function asList(
  value: unknown,
  maxLength: number,
): readonly unknown[] | undefined {
  if (!Array.isArray(value) || value.length > maxLength) {
    return undefined;
  }
  const list: readonly unknown[] = value;
  return list;
}

function isCount(value: unknown, min: number): value is number {
  return (
    typeof value === "number" && Number.isSafeInteger(value) && value >= min
  );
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

function isSyntax(value: unknown): value is MarkdownSyntax {
  return value === "markdown" || value === "mdx";
}

function readObservation(value: unknown): Observation | undefined {
  const obj = asPlain(value);
  if (
    obj === undefined ||
    !hasKeys(obj, ["dimension", "value", "range", "line", "text"])
  ) {
    return undefined;
  }
  const dimension = field(obj, "dimension");
  const answer = field(obj, "value");
  const text = field(obj, "text");
  const line = field(obj, "line");
  const range = asPlain(field(obj, "range"));
  if (
    typeof dimension !== "string" ||
    !isCheckId(dimension) ||
    typeof answer !== "string" ||
    answer.length === 0 ||
    answer.length > MAX_OBSERVATION_VALUE_LENGTH ||
    hasControlCharacter(answer) ||
    typeof text !== "string" ||
    text.length > MAX_EVIDENCE_LENGTH ||
    !isCount(line, 1) ||
    range === undefined ||
    !hasKeys(range, ["start", "end"])
  ) {
    return undefined;
  }
  const start = field(range, "start");
  const end = field(range, "end");
  if (!isCount(start, 0) || !isCount(end, 0) || start > end) {
    return undefined;
  }
  return { dimension, value: answer, range: { start, end }, line, text };
}

function readObservations(value: unknown): Observation[] | undefined {
  const list = asList(value, MAX_STORED_OBSERVATIONS);
  if (list === undefined) {
    return undefined;
  }
  const result: Observation[] = [];
  for (const item of list) {
    const observation = readObservation(item);
    if (observation === undefined) {
      return undefined;
    }
    result.push(observation);
  }
  return result;
}

function readProblems(value: unknown): ExtractionProblem[] | undefined {
  const list = asList(value, MAX_STORED_PROBLEMS);
  if (list === undefined) {
    return undefined;
  }
  const seen = new Set<string>();
  const result: ExtractionProblem[] = [];
  for (const item of list) {
    const obj = asPlain(item);
    if (obj === undefined || !hasKeys(obj, ["extractorId", "kind", "count"])) {
      return undefined;
    }
    const extractorId = field(obj, "extractorId");
    const kind = field(obj, "kind");
    const count = field(obj, "count");
    if (
      typeof extractorId !== "string" ||
      !isCheckId(extractorId) ||
      (kind !== "threw" && kind !== "bad-finding" && kind !== "too-many") ||
      !isCount(count, 1)
    ) {
      return undefined;
    }
    const identity = `${kind}|${extractorId}`;
    if (seen.has(identity)) {
      return undefined;
    }
    seen.add(identity);
    result.push({ extractorId, kind, count });
  }
  return result;
}

/** Keys must be non-empty, short and strictly increasing (code unit order). */
function readKeys(value: unknown, maxKeys: number): string[] | undefined {
  const list = asList(value, maxKeys);
  if (list === undefined || list.length === 0) {
    return undefined;
  }
  const keys: string[] = [];
  let previous: string | undefined;
  for (const item of list) {
    if (
      typeof item !== "string" ||
      item.length === 0 ||
      item.length > MAX_PROPER_NOUN_KEY_LENGTH ||
      (previous !== undefined && !(previous < item))
    ) {
      return undefined;
    }
    previous = item;
    keys.push(item);
  }
  return keys;
}

function readTitleHeadings(
  value: unknown,
  observations: readonly Observation[],
): TitleHeading[] | undefined {
  // Strictly increasing in-range indexes already cap the count, so this bound
  // only refuses an oversized list early.
  const list = asList(value, observations.length);
  if (list === undefined) {
    return undefined;
  }
  const result: TitleHeading[] = [];
  let previous = -1;
  for (const item of list) {
    const obj = asPlain(item);
    if (obj === undefined || !hasKeys(obj, ["observation", "keys"])) {
      return undefined;
    }
    const index = field(obj, "observation");
    if (
      !isCount(index, 0) ||
      index <= previous ||
      index >= observations.length
    ) {
      return undefined;
    }
    const target = observations[index];
    if (
      target === undefined ||
      target.value !== "title" ||
      !TITLE_DIMENSIONS.includes(target.dimension)
    ) {
      return undefined;
    }
    const keys = readKeys(field(obj, "keys"), MAX_TITLE_HEADING_KEYS);
    if (keys === undefined) {
      return undefined;
    }
    previous = index;
    result.push({ observation: index, keys });
  }
  return result;
}

function readWordCase(value: unknown): WordCaseEntry[] | undefined {
  const list = asList(value, MAX_DOC_WORD_KEYS);
  if (list === undefined) {
    return undefined;
  }
  const result: WordCaseEntry[] = [];
  let previous: string | undefined;
  for (const item of list) {
    const triple = asList(item, 3);
    if (triple === undefined || triple.length !== 3) {
      return undefined;
    }
    const [key, upper, lower] = triple;
    if (
      typeof key !== "string" ||
      key.length === 0 ||
      key.length > MAX_PROPER_NOUN_KEY_LENGTH ||
      (previous !== undefined && !(previous < key)) ||
      !isCount(upper, 0) ||
      !isCount(lower, 0)
    ) {
      return undefined;
    }
    previous = key;
    result.push([key, upper, lower]);
  }
  return result;
}

/** [key, form, count, marked, lower] entries (lower: lower-case uses of the key in the doc): keys strictly increasing, forms that map back to their key, a marked form has marked >= count. */
function readWordForms(value: unknown): WordFormEntry[] | undefined {
  const list = asList(value, MAX_DOC_WORD_KEYS);
  if (list === undefined) {
    return undefined;
  }
  const result: WordFormEntry[] = [];
  let previous: string | undefined;
  for (const item of list) {
    const entry = asList(item, 5);
    if (entry === undefined || entry.length !== 5) {
      return undefined;
    }
    const [key, form, count, marked, lower] = entry;
    if (
      typeof key !== "string" ||
      typeof form !== "string" ||
      key.length === 0 ||
      form.length === 0 ||
      form.length > MAX_PROPER_NOUN_KEY_LENGTH ||
      hasControlCharacter(form) ||
      properNounKey(form) !== key ||
      (previous !== undefined && !(previous < key)) ||
      !isCount(count, 1) ||
      !isCount(marked, 0) ||
      !isCount(lower, 0) ||
      (isMarkedForm(form) && marked < count)
    ) {
      return undefined;
    }
    previous = key;
    result.push([key, form, count, marked, lower]);
  }
  return result;
}

/** Offsets [start, end) pairs inside the text: ascending, not overlapping. */
function isNameList(value: unknown, textLength: number): value is number[] {
  const list = asList(value, textLength * 2);
  if (list === undefined || list.length % 2 !== 0) {
    return false;
  }
  let previousEnd = 0;
  for (let i = 0; i < list.length; i += 2) {
    const start = list[i];
    const end = list[i + 1];
    if (
      !isCount(start, 0) ||
      !isCount(end, 0) ||
      start < previousEnd ||
      start >= end ||
      end > textLength
    ) {
      return false;
    }
    previousEnd = end;
  }
  return true;
}

function readTemplates(value: unknown): StoredTemplate[] | undefined {
  const list = asList(value, MAX_TEMPLATES_PER_DOC);
  if (list === undefined) {
    return undefined;
  }
  const result: StoredTemplate[] = [];
  for (const item of list) {
    const tuple = asList(item, 5);
    if (tuple === undefined || tuple.length !== 5) {
      return undefined;
    }
    const [templateText, line, names, start, end] = tuple;
    if (
      typeof templateText !== "string" ||
      templateText.length === 0 ||
      templateText.length > MAX_TEMPLATE_LENGTH ||
      !isCount(line, 1) ||
      !isNameList(names, templateText.length) ||
      !isCount(start, 0) ||
      !isCount(end, 1) ||
      start >= end
    ) {
      return undefined;
    }
    result.push(
      Object.freeze([
        templateText,
        line,
        Object.freeze([...names]),
        start,
        end,
      ] as const),
    );
  }
  return result;
}

function readFrontmatter(value: unknown): StoredFrontmatter | undefined {
  const obj = asPlain(value);
  if (obj === undefined || !hasKeys(obj, ["format", "fields"])) {
    return undefined;
  }
  const format = field(obj, "format");
  const list = asList(field(obj, "fields"), MAX_FRONTMATTER_FIELDS);
  if ((format !== "yaml" && format !== "toml") || list === undefined) {
    return undefined;
  }
  const seen = new Set<string>();
  const fields: [string, string][] = [];
  for (const item of list) {
    const pair = asList(item, 2);
    if (pair === undefined || pair.length !== 2) {
      return undefined;
    }
    const [key, text] = pair;
    if (
      typeof key !== "string" ||
      typeof text !== "string" ||
      // frontmatter-data.ts bounds no key length; the value limit is reused.
      key.length > MAX_FRONTMATTER_VALUE_LENGTH ||
      text.length > MAX_FRONTMATTER_VALUE_LENGTH ||
      seen.has(key)
    ) {
      return undefined;
    }
    seen.add(key);
    fields.push([key, text]);
  }
  return { format, fields: Object.freeze(fields) };
}

function readAnalysed(
  obj: Plain,
  syntax: MarkdownSyntax,
): AnalysedDoc | undefined {
  const hasFrontmatter = Object.hasOwn(obj, "frontmatter");
  const frontmatter = hasFrontmatter
    ? readFrontmatter(field(obj, "frontmatter"))
    : undefined;
  if (hasFrontmatter && frontmatter === undefined) {
    return undefined;
  }
  const observations = readObservations(field(obj, "observations"));
  if (observations === undefined) {
    return undefined;
  }
  const titleHeadings = readTitleHeadings(
    field(obj, "titleHeadings"),
    observations,
  );
  const wordCase = readWordCase(field(obj, "wordCase"));
  const wordForms = readWordForms(field(obj, "wordForms"));
  const problems = readProblems(field(obj, "problems"));
  const templates = readTemplates(field(obj, "templates"));
  if (
    titleHeadings === undefined ||
    wordCase === undefined ||
    wordForms === undefined ||
    problems === undefined ||
    templates === undefined
  ) {
    return undefined;
  }
  return Object.freeze({
    kind: "analysed",
    syntax,
    frontmatter,
    observations: Object.freeze(observations),
    titleHeadings: Object.freeze(titleHeadings),
    wordCase: Object.freeze(wordCase),
    wordForms: Object.freeze(wordForms),
    problems: Object.freeze(problems),
    templates: Object.freeze(templates),
  });
}

function readOptionalCount(obj: Plain, key: string): number | undefined | null {
  if (!Object.hasOwn(obj, key)) {
    return undefined;
  }
  const value = obj[key];
  return isCount(value, 1) ? value : null;
}

function readSkipped(
  obj: Plain,
  syntax: MarkdownSyntax,
): SkippedAnalysis | undefined {
  const reason = field(obj, "reason");
  if (typeof reason !== "string" || !STORABLE_SKIP_REASONS.includes(reason)) {
    return undefined;
  }
  const message = Object.hasOwn(obj, "message") ? obj["message"] : undefined;
  if (
    message !== undefined &&
    (typeof message !== "string" || message.length > MAX_SKIP_MESSAGE_LENGTH)
  ) {
    return undefined;
  }
  const line = readOptionalCount(obj, "line");
  const column = readOptionalCount(obj, "column");
  if (line === null || column === null) {
    return undefined;
  }
  return Object.freeze({
    kind: "skipped",
    syntax,
    // The list above holds only PrepareSkipReason values.
    reason: reason as Exclude<PrepareSkipReason, "time-limit">,
    message,
    line,
    column,
  });
}

/** The parse passed to readBlobEntry: a checked copy, or undefined for anything else. */
export function parseDocAnalysis(data: unknown): DocAnalysis | undefined {
  const obj = asPlain(data);
  if (obj === undefined) {
    return undefined;
  }
  const syntax = field(obj, "syntax");
  if (!isSyntax(syntax)) {
    return undefined;
  }
  const kind = field(obj, "kind");
  if (
    kind === "analysed" &&
    hasKeys(
      obj,
      [
        "kind",
        "syntax",
        "observations",
        "titleHeadings",
        "wordCase",
        "wordForms",
        "problems",
        "templates",
      ],
      ["frontmatter"],
    )
  ) {
    return readAnalysed(obj, syntax);
  }
  if (
    kind === "skipped" &&
    hasKeys(obj, ["kind", "syntax", "reason"], ["message", "line", "column"])
  ) {
    return readSkipped(obj, syntax);
  }
  return undefined;
}
