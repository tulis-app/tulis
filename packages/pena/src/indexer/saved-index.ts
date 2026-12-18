import { MAX_MANIFEST_FILES } from "../cache/manifests.js";
import type { DocType } from "../doc-types/resolve-doc-type.js";
import type { ExtractionProblemKind } from "../extract/run-extractors.js";
import { isSafeTreePath } from "../git/list-tree.js";
import {
  MAX_PROPER_NOUNS,
  MAX_PROPER_NOUN_KEY_LENGTH,
  properNounKey,
} from "../headings/proper-nouns.js";
import { isObjectId } from "../git/ref-name.js";
import type { MarkdownSyntax } from "../markdown/parse-markdown.js";
import {
  MIN_RECENCY_WEIGHT,
  type Recency,
  type RecencySkipReason,
} from "./recency-model.js";
import type { PrepareSkipReason } from "../prepare/prepare-doc.js";
import { templateHash } from "../templates/count-templates.js";
import {
  MAX_SAVED_TEMPLATE_TYPE_ROWS,
  MAX_SAVED_TEMPLATES,
  MAX_TEMPLATE_LENGTH,
  type TemplateCount,
  type TemplateCounts,
} from "../templates/template-types.js";
import type {
  DimensionCounts,
  DocTypeCounts,
  IndexCounts,
  ScopeCounts,
  ValueCount,
} from "./aggregate.js";
import {
  MAX_INDEX_WARNINGS,
  type IndexedDoc,
  type IndexedDocOutcome,
  type IndexStats,
  type IndexWarning,
} from "./build-index.js";
import type { DocListingWarning } from "./list-docs.js";

export const SAVED_INDEX_VERSION = 4;
export const MAX_SAVED_LISTING_WARNINGS = 10_000;

/** Longest string (UTF-16 code units) a saved index may hold. */
const MAX_STRING_LENGTH = 10_000;

export interface SavedIndex {
  /** indexSettingsHash of the run. 64 lower-case hex characters. */
  readonly settingsHash: string;
  /** How the docs were weighted in the run. */
  readonly recency: Recency;
  readonly docs: readonly IndexedDoc[];
  /** Sorted, no duplicates. */
  readonly properNouns: readonly string[];
  /** Sorted by key, at most MAX_PROPER_NOUNS; keys are learned proper nouns or marked forms used like one. */
  readonly properNounForms: ReadonlyMap<string, string>;
  readonly counts: IndexCounts;
  /** Template counts; the text is saved once, in the repo list. */
  readonly templates: TemplateCounts;
  readonly stats: IndexStats;
  readonly warnings: readonly IndexWarning[];
  readonly moreWarnings: number;
  /** Every listing warning of the run, in listing order; null when there were more than MAX_SAVED_LISTING_WARNINGS. */
  readonly listingWarnings: readonly DocListingWarning[] | null;
}

const RECENCY_SKIP_REASONS: readonly string[] = [
  "shallow-clone",
  "no-history",
  "unavailable",
] satisfies readonly RecencySkipReason[];
const MAX_HALF_LIFE_DAYS = 36_500;

const OUTCOMES: readonly string[] = [
  "analysed",
  "skipped",
  "too-large",
  "missing",
] satisfies readonly IndexedDocOutcome[];
const SYNTAXES: readonly string[] = [
  "markdown",
  "mdx",
] satisfies readonly MarkdownSyntax[];
const LISTING_SKIP_REASONS: readonly string[] = [
  "symlink",
  "submodule",
  "unsafe-path",
];
const DOC_SKIP_REASONS: readonly string[] = [
  "invalid-mdx",
  "too-deep",
  "preparation-error",
  "time-limit",
] satisfies readonly Exclude<PrepareSkipReason, "non-english">[];
const PROBLEM_KINDS: readonly string[] = [
  "threw",
  "bad-finding",
  "too-many",
] satisfies readonly ExtractionProblemKind[];
const STAT_KEYS = [
  "docs",
  "blobs",
  "fromCache",
  "analysed",
  "skipped",
  "nonEnglish",
  "tooLarge",
  "missing",
  "sameContent",
] as const satisfies readonly (keyof IndexStats)[];

// ---------------------------------------------------------------- writing

function encodeDocType(docType: DocType | undefined): unknown {
  if (docType === undefined) return null;
  switch (docType.from) {
    case "none":
      return { from: "none" };
    case "rule":
      return { from: "rule", type: docType.type, rule: docType.rule };
    case "frontmatter":
    case "folder":
      return { from: docType.from, type: docType.type };
  }
}

function encodeWarning(warning: IndexWarning): unknown {
  switch (warning.kind) {
    case "skipped-entry":
      return { kind: warning.kind, path: warning.path, reason: warning.reason };
    case "undecodable-name":
    case "missing-blob":
      return { kind: warning.kind, path: warning.path };
    case "too-large":
      return { kind: warning.kind, path: warning.path, size: warning.size };
    case "skipped-doc":
      return {
        kind: warning.kind,
        path: warning.path,
        reason: warning.reason,
        message: warning.message ?? null,
        line: warning.line ?? null,
        column: warning.column ?? null,
      };
    case "extractor-problem":
      return {
        kind: warning.kind,
        path: warning.path,
        extractorId: warning.extractorId,
        problem: warning.problem,
        count: warning.count,
      };
  }
}

function encodeRecency(recency: Recency): unknown {
  if (recency.kind === "equal") {
    return { kind: "equal", reason: recency.reason };
  }
  return {
    kind: "weighted",
    halfLifeDays: recency.halfLifeDays,
    complete: recency.complete,
  };
}

function encodeScope(scope: ScopeCounts): unknown {
  return {
    docs: scope.docs,
    dimensions: [...scope.dimensions].map(([dimension, values]) => [
      dimension,
      [...values].map(([value, count]) => [
        value,
        {
          observations: count.observations,
          docs: count.docs,
          weight: count.weight,
        },
      ]),
    ]),
    dimensionDocs: [...scope.dimensionDocs],
  };
}

function encodeCounts(counts: IndexCounts): unknown {
  return {
    repo: encodeScope(counts.repo),
    docTypes: [...counts.docTypes].map(([name, scope]) => [
      name,
      {
        ...(encodeScope(scope) as object),
        assignedBy: {
          frontmatter: scope.assignedBy.frontmatter,
          folder: scope.assignedBy.folder,
          rules: [...scope.assignedBy.rules],
        },
      },
    ]),
    untypedDocs: counts.untypedDocs,
  };
}

function encodeTemplates(templates: TemplateCounts): unknown {
  return {
    repo: [...templates.repo].map(([hash, count]) => [
      hash,
      count.text,
      count.uses,
      count.docs,
    ]),
    docTypes: [...templates.docTypes].map(([name, scope]) => [
      name,
      [...scope].map(([hash, count]) => [hash, count.uses, count.docs]),
    ]),
  };
}

/**
 * Plain JSON data (Maps become arrays of pairs, in their order). Throws Error
 * for a value that parseSavedIndex would not read back.
 */
export function savedIndexData(saved: SavedIndex): unknown {
  const data = {
    version: SAVED_INDEX_VERSION,
    settingsHash: saved.settingsHash,
    recency: encodeRecency(saved.recency),
    docs: saved.docs.map((doc) => ({
      path: doc.path,
      blobId: doc.blobId,
      syntax: doc.syntax,
      outcome: doc.outcome,
      docType: encodeDocType(doc.docType),
      weight: doc.weight,
    })),
    properNouns: [...saved.properNouns],
    properNounForms: [...saved.properNounForms],
    counts: encodeCounts(saved.counts),
    templates: encodeTemplates(saved.templates),
    stats: { ...saved.stats },
    warnings: saved.warnings.map(encodeWarning),
    moreWarnings: saved.moreWarnings,
    listingWarnings:
      saved.listingWarnings === null
        ? null
        : saved.listingWarnings.map(encodeWarning),
  };
  if (parseSavedIndex(data) === undefined) {
    throw new Error("The index cannot be saved: it would not read back");
  }
  return data;
}

// ---------------------------------------------------------------- reading

type Plain = Readonly<Record<string, unknown>>;

/** A plain object from JSON.parse with exactly these own keys, or undefined. */
function exact(value: unknown, keys: readonly string[]): Plain | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return undefined;
  }
  const proto: unknown = Object.getPrototypeOf(value);
  if (proto !== Object.prototype && proto !== null) return undefined;
  const own = Object.keys(value);
  if (own.length !== keys.length) return undefined;
  for (const key of keys) {
    if (!Object.hasOwn(value, key)) return undefined;
  }
  return value as Plain;
}

function count(value: unknown): number | undefined {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0
    ? value
    : undefined;
}

function text(value: unknown): string | undefined {
  return typeof value === "string" && value.length <= MAX_STRING_LENGTH
    ? value
    : undefined;
}

function oneOf(value: unknown, allowed: readonly string[]): string | undefined {
  return typeof value === "string" && allowed.includes(value)
    ? value
    : undefined;
}

function list(value: unknown, max: number): readonly unknown[] | undefined {
  return Array.isArray(value) && value.length <= max
    ? (value as readonly unknown[])
    : undefined;
}

/** [key, value] pairs of an array, or undefined when one is not a pair. */
function pairs(
  value: unknown,
  max: number,
): readonly (readonly [unknown, unknown])[] | undefined {
  const items = list(value, max);
  if (items === undefined) return undefined;
  const result: (readonly [unknown, unknown])[] = [];
  for (const item of items) {
    if (!Array.isArray(item) || item.length !== 2) return undefined;
    result.push([item[0], item[1]] as const);
  }
  return result;
}

const NO_LIMIT = Number.MAX_SAFE_INTEGER;

function parseDocType(value: unknown): DocType | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const from: unknown = (value as Plain)["from"];
  if (from === "none") {
    return exact(value, ["from"]) === undefined ? undefined : { from: "none" };
  }
  if (from === "frontmatter" || from === "folder") {
    const plain = exact(value, ["from", "type"]);
    const type = text(plain?.["type"]);
    return type === undefined ? undefined : { from, type };
  }
  if (from === "rule") {
    const plain = exact(value, ["from", "type", "rule"]);
    const type = text(plain?.["type"]);
    const rule = count(plain?.["rule"]);
    if (type === undefined || rule === undefined) return undefined;
    return { from: "rule", type, rule };
  }
  return undefined;
}

function parseRecency(value: unknown): Recency | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const kind = (value as Plain)["kind"];
  if (kind === "equal") {
    const plain = exact(value, ["kind", "reason"]);
    if (plain === undefined) return undefined;
    const reason = oneOf(plain["reason"], RECENCY_SKIP_REASONS);
    if (reason === undefined) return undefined;
    return { kind: "equal", reason: reason as RecencySkipReason };
  }
  if (kind === "weighted") {
    const plain = exact(value, ["kind", "halfLifeDays", "complete"]);
    if (plain === undefined) return undefined;
    const halfLifeDays = plain["halfLifeDays"];
    const complete = plain["complete"];
    if (
      typeof halfLifeDays !== "number" ||
      !Number.isInteger(halfLifeDays) ||
      halfLifeDays < 1 ||
      halfLifeDays > MAX_HALF_LIFE_DAYS ||
      typeof complete !== "boolean"
    ) {
      return undefined;
    }
    return { kind: "weighted", halfLifeDays, complete };
  }
  return undefined;
}

function parseDocs(value: unknown): readonly IndexedDoc[] | undefined {
  const items = list(value, MAX_MANIFEST_FILES);
  if (items === undefined) return undefined;
  const docs: IndexedDoc[] = [];
  let idLength = 0;
  for (const item of items) {
    const plain = exact(item, [
      "path",
      "blobId",
      "syntax",
      "outcome",
      "docType",
      "weight",
    ]);
    if (plain === undefined) return undefined;
    const weight = plain["weight"];
    if (
      typeof weight !== "number" ||
      !Number.isFinite(weight) ||
      weight < MIN_RECENCY_WEIGHT ||
      weight > 1
    ) {
      return undefined;
    }
    const path = plain["path"];
    const blobId = plain["blobId"];
    if (typeof path !== "string" || typeof blobId !== "string") {
      return undefined;
    }
    if (path.length > MAX_STRING_LENGTH || !isSafeTreePath(path)) {
      return undefined;
    }
    if (!isObjectId(blobId)) return undefined;
    if (idLength === 0) idLength = blobId.length;
    if (blobId.length !== idLength) return undefined;
    const syntax = oneOf(plain["syntax"], SYNTAXES);
    const outcome = oneOf(plain["outcome"], OUTCOMES);
    if (syntax === undefined || outcome === undefined) return undefined;
    let docType: DocType | undefined;
    if (outcome === "analysed") {
      docType = parseDocType(plain["docType"]);
      if (docType === undefined) return undefined;
    } else if (plain["docType"] !== null) {
      return undefined;
    }
    docs.push({
      path,
      blobId,
      syntax: syntax as MarkdownSyntax,
      outcome: outcome as IndexedDocOutcome,
      docType,
      weight,
    });
  }
  return docs;
}

function parseProperNouns(value: unknown): readonly string[] | undefined {
  const items = list(value, NO_LIMIT);
  if (items === undefined) return undefined;
  const nouns: string[] = [];
  for (const item of items) {
    const noun = text(item);
    if (noun === undefined) return undefined;
    const previous = nouns.at(-1);
    if (previous !== undefined && !(previous < noun)) return undefined;
    nouns.push(noun);
  }
  return nouns;
}

/** [key, form] pairs sorted by key, at most MAX_PROPER_NOUNS, each form mapping back to its key. */
function parseProperNounForms(
  value: unknown,
): ReadonlyMap<string, string> | undefined {
  const entries = pairs(value, MAX_PROPER_NOUNS);
  if (entries === undefined) return undefined;
  const forms = new Map<string, string>();
  let previous: string | undefined;
  for (const [rawKey, rawForm] of entries) {
    const key = text(rawKey);
    const form = text(rawForm);
    if (
      key === undefined ||
      form === undefined ||
      key.length === 0 ||
      hasControlCharacter(form) ||
      form.length === 0 ||
      form.length > MAX_PROPER_NOUN_KEY_LENGTH ||
      properNounKey(form) !== key ||
      (previous !== undefined && !(previous < key))
    ) {
      return undefined;
    }
    previous = key;
    forms.set(key, form);
  }
  return forms;
}

function hasControlCharacter(value: string): boolean {
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    if (code < 0x20 || code === 0x7f) return true;
  }
  return false;
}

function parseValueCount(value: unknown): ValueCount | undefined {
  const plain = exact(value, ["observations", "docs", "weight"]);
  if (plain === undefined) return undefined;
  const observations = count(plain["observations"]);
  const docs = count(plain["docs"]);
  const weight = plain["weight"];
  if (observations === undefined || docs === undefined) return undefined;
  if (
    typeof weight !== "number" ||
    !Number.isFinite(weight) ||
    weight < 0 ||
    weight > observations
  ) {
    return undefined;
  }
  return { observations, docs, weight };
}

function parseDimensions(value: unknown): DimensionCounts | undefined {
  const entries = pairs(value, NO_LIMIT);
  if (entries === undefined) return undefined;
  const dimensions = new Map<string, ReadonlyMap<string, ValueCount>>();
  for (const [name, valueList] of entries) {
    const dimension = text(name);
    if (dimension === undefined || dimensions.has(dimension)) return undefined;
    const valueEntries = pairs(valueList, NO_LIMIT);
    if (valueEntries === undefined) return undefined;
    const values = new Map<string, ValueCount>();
    for (const [rawValue, rawCount] of valueEntries) {
      const key = text(rawValue);
      const valueCount = parseValueCount(rawCount);
      if (key === undefined || valueCount === undefined || values.has(key)) {
        return undefined;
      }
      values.set(key, valueCount);
    }
    dimensions.set(dimension, values);
  }
  return dimensions;
}

/** Sorted dimension to a positive count of at most `maxDocs`, with exactly the keys of `dimensions`. */
function parseDimensionDocs(
  value: unknown,
  dimensions: DimensionCounts,
  maxDocs: number,
): ReadonlyMap<string, number> | undefined {
  const entries = pairs(value, NO_LIMIT);
  if (entries === undefined || entries.length !== dimensions.size) {
    return undefined;
  }
  const result = new Map<string, number>();
  let previous: string | undefined;
  for (const [rawName, rawDocs] of entries) {
    const name = text(rawName);
    const docs = count(rawDocs);
    if (name === undefined || docs === undefined) return undefined;
    if (docs < 1 || docs > maxDocs || !dimensions.has(name)) return undefined;
    if (previous !== undefined && !(previous < name)) return undefined;
    previous = name;
    result.set(name, docs);
  }
  return result;
}

function parseScope(value: unknown): ScopeCounts | undefined {
  const plain = exact(value, ["docs", "dimensions", "dimensionDocs"]);
  if (plain === undefined) return undefined;
  const docs = count(plain["docs"]);
  const dimensions = parseDimensions(plain["dimensions"]);
  if (docs === undefined || dimensions === undefined) return undefined;
  const dimensionDocs = parseDimensionDocs(
    plain["dimensionDocs"],
    dimensions,
    docs,
  );
  if (dimensionDocs === undefined) return undefined;
  return { docs, dimensions, dimensionDocs };
}

function parseDocTypeCounts(value: unknown): DocTypeCounts | undefined {
  const plain = exact(value, [
    "docs",
    "dimensions",
    "dimensionDocs",
    "assignedBy",
  ]);
  if (plain === undefined) return undefined;
  const scope = parseScope({
    docs: plain["docs"],
    dimensions: plain["dimensions"],
    dimensionDocs: plain["dimensionDocs"],
  });
  const assigned = exact(plain["assignedBy"], [
    "frontmatter",
    "folder",
    "rules",
  ]);
  if (scope === undefined || assigned === undefined) return undefined;
  const frontmatter = count(assigned["frontmatter"]);
  const folder = count(assigned["folder"]);
  const ruleEntries = pairs(assigned["rules"], NO_LIMIT);
  if (
    frontmatter === undefined ||
    folder === undefined ||
    ruleEntries === undefined
  ) {
    return undefined;
  }
  const rules = new Map<number, number>();
  for (const [rawRule, rawDocs] of ruleEntries) {
    const rule = count(rawRule);
    const docs = count(rawDocs);
    if (rule === undefined || docs === undefined || rules.has(rule)) {
      return undefined;
    }
    rules.set(rule, docs);
  }
  return { ...scope, assignedBy: { frontmatter, folder, rules } };
}

function parseCounts(value: unknown): IndexCounts | undefined {
  const plain = exact(value, ["repo", "docTypes", "untypedDocs"]);
  if (plain === undefined) return undefined;
  const repo = parseScope(plain["repo"]);
  const untypedDocs = count(plain["untypedDocs"]);
  const entries = pairs(plain["docTypes"], NO_LIMIT);
  if (
    repo === undefined ||
    untypedDocs === undefined ||
    entries === undefined
  ) {
    return undefined;
  }
  const docTypes = new Map<string, DocTypeCounts>();
  for (const [rawName, rawCounts] of entries) {
    const name = text(rawName);
    const counts = parseDocTypeCounts(rawCounts);
    if (name === undefined || counts === undefined || docTypes.has(name)) {
      return undefined;
    }
    docTypes.set(name, counts);
  }
  return { repo, docTypes, untypedDocs };
}

/** A count of 1 or more, as uses and docs of a template. */
function positiveCount(value: unknown): number | undefined {
  const result = count(value);
  return result === undefined || result < 1 ? undefined : result;
}

function isHash(value: unknown): value is string {
  return typeof value === "string" && /^[0-9a-f]{64}$/.test(value);
}

/** [hash, text, uses, docs] rows: sorted by hash, no repeats, hash matches text. */
function parseRepoTemplates(
  value: unknown,
): Map<string, TemplateCount> | undefined {
  const rows = list(value, MAX_SAVED_TEMPLATES);
  if (rows === undefined) return undefined;
  const result = new Map<string, TemplateCount>();
  let previous: string | undefined;
  for (const row of rows) {
    if (!Array.isArray(row) || row.length !== 4) return undefined;
    const [hash, templateText, uses, docs] = row as readonly unknown[];
    if (
      !isHash(hash) ||
      typeof templateText !== "string" ||
      templateText.length < 1 ||
      templateText.length > MAX_TEMPLATE_LENGTH ||
      (previous !== undefined && !(previous < hash)) ||
      templateHash(templateText) !== hash
    ) {
      return undefined;
    }
    const usesCount = positiveCount(uses);
    const docsCount = positiveCount(docs);
    if (
      usesCount === undefined ||
      docsCount === undefined ||
      docsCount > usesCount
    ) {
      return undefined;
    }
    previous = hash;
    result.set(hash, { text: templateText, uses: usesCount, docs: docsCount });
  }
  return result;
}

/** [hash, uses, docs] rows of one doc type (at most `maxRows`): sorted, no repeats, each known to the repo and not above it. */
function parseTypeTemplates(
  value: unknown,
  repo: ReadonlyMap<string, TemplateCount>,
  maxRows: number,
): Map<string, TemplateCount> | undefined {
  const rows = list(value, maxRows);
  if (rows === undefined) return undefined;
  const result = new Map<string, TemplateCount>();
  let previous: string | undefined;
  for (const row of rows) {
    if (!Array.isArray(row) || row.length !== 3) return undefined;
    const [hash, uses, docs] = row as readonly unknown[];
    if (!isHash(hash) || (previous !== undefined && !(previous < hash))) {
      return undefined;
    }
    const inRepo = repo.get(hash);
    const usesCount = positiveCount(uses);
    const docsCount = positiveCount(docs);
    if (
      inRepo === undefined ||
      usesCount === undefined ||
      docsCount === undefined ||
      docsCount > usesCount ||
      usesCount > inRepo.uses ||
      docsCount > inRepo.docs
    ) {
      return undefined;
    }
    previous = hash;
    result.set(hash, { text: inRepo.text, uses: usesCount, docs: docsCount });
  }
  return result;
}

function parseTemplates(value: unknown): TemplateCounts | undefined {
  const plain = exact(value, ["repo", "docTypes"]);
  if (plain === undefined) return undefined;
  const repo = parseRepoTemplates(plain["repo"]);
  const entries = pairs(plain["docTypes"], NO_LIMIT);
  if (repo === undefined || entries === undefined) return undefined;
  const docTypes = new Map<string, ReadonlyMap<string, TemplateCount>>();
  let previous: string | undefined;
  let rowsLeft = MAX_SAVED_TEMPLATE_TYPE_ROWS;
  for (const [rawName, rawRows] of entries) {
    const name = text(rawName);
    if (name === undefined || (previous !== undefined && !(previous < name))) {
      return undefined;
    }
    const rows = parseTypeTemplates(rawRows, repo, rowsLeft);
    if (rows === undefined) return undefined;
    rowsLeft -= rows.size;
    previous = name;
    docTypes.set(name, rows);
  }
  return { repo, docTypes };
}

function parseStats(value: unknown): IndexStats | undefined {
  const plain = exact(value, STAT_KEYS);
  if (plain === undefined) return undefined;
  const numbers: Record<string, number> = {};
  for (const key of STAT_KEYS) {
    const stat = count(plain[key]);
    if (stat === undefined) return undefined;
    numbers[key] = stat;
  }
  return {
    docs: numbers["docs"] ?? 0,
    blobs: numbers["blobs"] ?? 0,
    fromCache: numbers["fromCache"] ?? 0,
    analysed: numbers["analysed"] ?? 0,
    skipped: numbers["skipped"] ?? 0,
    nonEnglish: numbers["nonEnglish"] ?? 0,
    tooLarge: numbers["tooLarge"] ?? 0,
    missing: numbers["missing"] ?? 0,
    sameContent: numbers["sameContent"] ?? 0,
  };
}

function parseLine(value: unknown): number | undefined | null {
  if (value === null) return undefined;
  return count(value) ?? null;
}

/** The warning kinds a listing can produce. */
function parseListingWarning(value: unknown): DocListingWarning | undefined {
  const kind: unknown =
    typeof value === "object" && value !== null
      ? (value as Plain)["kind"]
      : undefined;
  if (kind === "skipped-entry") {
    const plain = exact(value, ["kind", "path", "reason"]);
    const path = text(plain?.["path"]);
    const reason = oneOf(plain?.["reason"], LISTING_SKIP_REASONS);
    if (path === undefined || reason === undefined) return undefined;
    return {
      kind,
      path,
      reason: reason as "symlink" | "submodule" | "unsafe-path",
    };
  }
  if (kind === "undecodable-name") {
    const plain = exact(value, ["kind", "path"]);
    const path = text(plain?.["path"]);
    return path === undefined ? undefined : { kind, path };
  }
  return undefined;
}

function parseWarning(value: unknown): IndexWarning | undefined {
  const kind: unknown =
    typeof value === "object" && value !== null
      ? (value as Plain)["kind"]
      : undefined;
  switch (kind) {
    case "skipped-entry":
    case "undecodable-name":
      return parseListingWarning(value);
    case "too-large": {
      const plain = exact(value, ["kind", "path", "size"]);
      const path = text(plain?.["path"]);
      const size = count(plain?.["size"]);
      if (path === undefined || size === undefined) return undefined;
      return { kind, path, size };
    }
    case "missing-blob": {
      const plain = exact(value, ["kind", "path"]);
      const path = text(plain?.["path"]);
      return path === undefined ? undefined : { kind, path };
    }
    case "skipped-doc": {
      const plain = exact(value, [
        "kind",
        "path",
        "reason",
        "message",
        "line",
        "column",
      ]);
      if (plain === undefined) return undefined;
      const path = text(plain["path"]);
      const reason = oneOf(plain["reason"], DOC_SKIP_REASONS);
      const message =
        plain["message"] === null ? undefined : text(plain["message"]);
      const line = parseLine(plain["line"]);
      const column = parseLine(plain["column"]);
      if (
        path === undefined ||
        reason === undefined ||
        (message === undefined && plain["message"] !== null) ||
        line === null ||
        column === null
      ) {
        return undefined;
      }
      return {
        kind,
        path,
        reason: reason as Exclude<PrepareSkipReason, "non-english">,
        message,
        line,
        column,
      };
    }
    case "extractor-problem": {
      const plain = exact(value, [
        "kind",
        "path",
        "extractorId",
        "problem",
        "count",
      ]);
      const path = text(plain?.["path"]);
      const extractorId = text(plain?.["extractorId"]);
      const problem = oneOf(plain?.["problem"], PROBLEM_KINDS);
      const total = count(plain?.["count"]);
      if (
        path === undefined ||
        extractorId === undefined ||
        problem === undefined ||
        total === undefined
      ) {
        return undefined;
      }
      return {
        kind,
        path,
        extractorId,
        problem: problem as ExtractionProblemKind,
        count: total,
      };
    }
    default:
      return undefined;
  }
}

function parseWarnings<T>(
  value: unknown,
  max: number,
  parseOne: (item: unknown) => T | undefined,
): readonly T[] | undefined {
  const items = list(value, max);
  if (items === undefined) return undefined;
  const result: T[] = [];
  for (const item of items) {
    const warning = parseOne(item);
    if (warning === undefined) return undefined;
    result.push(warning);
  }
  return result;
}

/** Strict: anything off returns undefined. Never throws. */
export function parseSavedIndex(data: unknown): SavedIndex | undefined {
  const plain = exact(data, [
    "version",
    "settingsHash",
    "recency",
    "docs",
    "properNouns",
    "properNounForms",
    "counts",
    "templates",
    "stats",
    "warnings",
    "moreWarnings",
    "listingWarnings",
  ]);
  if (plain === undefined || plain["version"] !== SAVED_INDEX_VERSION) {
    return undefined;
  }
  const settingsHash = plain["settingsHash"];
  if (
    typeof settingsHash !== "string" ||
    !/^[0-9a-f]{64}$/.test(settingsHash)
  ) {
    return undefined;
  }
  const recency = parseRecency(plain["recency"]);
  const docs = parseDocs(plain["docs"]);
  const properNouns = parseProperNouns(plain["properNouns"]);
  const properNounForms = parseProperNounForms(plain["properNounForms"]);
  const counts = parseCounts(plain["counts"]);
  const templates = parseTemplates(plain["templates"]);
  const stats = parseStats(plain["stats"]);
  const warnings = parseWarnings(
    plain["warnings"],
    MAX_INDEX_WARNINGS,
    parseWarning,
  );
  const moreWarnings = count(plain["moreWarnings"]);
  const listingWarnings =
    plain["listingWarnings"] === null
      ? null
      : parseWarnings(
          plain["listingWarnings"],
          MAX_SAVED_LISTING_WARNINGS,
          parseListingWarning,
        );
  if (
    recency === undefined ||
    docs === undefined ||
    properNouns === undefined ||
    properNounForms === undefined ||
    counts === undefined ||
    templates === undefined ||
    stats === undefined ||
    warnings === undefined ||
    moreWarnings === undefined ||
    listingWarnings === undefined
  ) {
    return undefined;
  }
  return {
    settingsHash,
    recency,
    docs,
    properNouns,
    properNounForms,
    counts,
    templates,
    stats,
    warnings,
    moreWarnings,
    listingWarnings,
  };
}
