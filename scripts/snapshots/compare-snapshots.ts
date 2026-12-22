import { isDeepStrictEqual } from "node:util";
import type { CorpusSnapshot } from "./snapshot-types.ts";

export interface SnapshotDifference {
  readonly corpus: string;
  /** True when nothing differs. */
  readonly same: boolean;
  /** Plain-English lines, at most MAX_DIFFERENCE_LINES, most important first. */
  readonly lines: readonly string[];
  /** How many differences were found, before the lines were capped. */
  readonly count: number;
}

export const MAX_DIFFERENCE_LINES = 15;

type JsonRecord = Record<string, unknown>;

function isRecord(value: unknown): value is JsonRecord {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function recordsOf(value: unknown): JsonRecord[] | undefined {
  return Array.isArray(value) ? value.filter(isRecord) : undefined;
}

function formatCount(value: number): string {
  return value.toLocaleString("en-US");
}

/** Fingerprints start with "#". They say nothing to a reader, so skip them. */
function isReadable(text: string): boolean {
  return !text.startsWith("#");
}

function readableName(value: unknown): string | undefined {
  return typeof value === "string" && isReadable(value) ? value : undefined;
}

function plural(count: number, one: string, many: string): string {
  return `${formatCount(count)} ${count === 1 ? one : many}`;
}

/** "no-clear-convention" becomes "no clear convention". */
function spoken(label: string): string {
  return label.replace(/[-_]/g, " ");
}

function numberChange(
  label: string,
  before: unknown,
  after: unknown,
): string | undefined {
  if (
    typeof before === "number" &&
    typeof after === "number" &&
    before !== after
  ) {
    return `${label} ${formatCount(before)} to ${formatCount(after)}`;
  }
  return undefined;
}

function winnerText(value: unknown): string | undefined {
  if (value === null) {
    return "none";
  }
  return readableName(value);
}

function statusLine(
  name: string,
  before: unknown,
  after: unknown,
): string | undefined {
  if (typeof before !== "string" || typeof after !== "string") {
    return undefined;
  }
  if (before === after) {
    return undefined;
  }
  if (!isReadable(before) || !isReadable(after)) {
    return `${name}: status changed`;
  }
  return `${name}: ${spoken(before)} to ${spoken(after)}`;
}

function winnerLine(
  name: string,
  before: unknown,
  after: unknown,
): string | undefined {
  const bothSimple =
    (before === null || typeof before === "string") &&
    (after === null || typeof after === "string");
  if (!bothSimple || before === after) {
    return undefined;
  }
  const oldText = winnerText(before);
  const newText = winnerText(after);
  if (oldText === undefined || newText === undefined) {
    return `${name}: winner changed`;
  }
  return `${name}: winner changed from ${oldText} to ${newText}`;
}

/** Compares the fields that one dimension entry carries. */
function entryLines(
  name: string,
  before: JsonRecord,
  after: JsonRecord,
): string[] {
  return [
    statusLine(name, before["status"], after["status"]),
    winnerLine(name, before["winner"], after["winner"]),
    prefixed(
      name,
      numberChange(
        "observations",
        before["totalObservations"],
        after["totalObservations"],
      ),
    ),
    prefixed(name, numberChange("docs", before["docs"], after["docs"])),
  ].filter((line) => line !== undefined);
}

function prefixed(name: string, text: string | undefined): string | undefined {
  return text === undefined ? undefined : `${name}: ${text}`;
}

function indexBy(
  items: readonly JsonRecord[],
  field: string,
): Map<string, JsonRecord> {
  const result = new Map<string, JsonRecord>();
  for (const item of items) {
    const key = item[field];
    if (typeof key === "string" && !result.has(key)) {
      result.set(key, item);
    }
  }
  return result;
}

interface KeyedChanges {
  readonly shared: readonly (readonly [JsonRecord, JsonRecord])[];
  readonly added: number;
  readonly removed: number;
}

function matchByKey(
  before: readonly JsonRecord[],
  after: readonly JsonRecord[],
  field: string,
): KeyedChanges {
  const oldByKey = indexBy(before, field);
  const newByKey = indexBy(after, field);
  const shared: (readonly [JsonRecord, JsonRecord])[] = [];
  let added = 0;
  for (const [key, entry] of newByKey) {
    const old = oldByKey.get(key);
    if (old === undefined) {
      added += 1;
    } else {
      shared.push([old, entry]);
    }
  }
  return { shared, added, removed: oldByKey.size - shared.length };
}

function addedRemovedLine(
  what: string,
  changes: KeyedChanges,
): string | undefined {
  const parts: string[] = [];
  if (changes.added > 0) {
    parts.push(`${formatCount(changes.added)} added`);
  }
  if (changes.removed > 0) {
    parts.push(`${formatCount(changes.removed)} removed`);
  }
  return parts.length === 0
    ? undefined
    : `report: ${what} ${parts.join(", ")}.`;
}

function dimensionLines(before: unknown, after: unknown): string[] {
  const oldItems = recordsOf(before);
  const newItems = recordsOf(after);
  if (oldItems === undefined || newItems === undefined) {
    return [];
  }
  const changes = matchByKey(oldItems, newItems, "dimension");
  const lines = changes.shared.flatMap(([old, current]) =>
    entryLines(String(current["dimension"]), old, current),
  );
  return [addedRemovedLine("dimensions", changes), ...lines].filter(
    (line) => line !== undefined,
  );
}

function docTypeLines(before: unknown, after: unknown): string[] {
  const oldTypes = recordsOf(before);
  const newTypes = recordsOf(after);
  if (oldTypes === undefined || newTypes === undefined) {
    return [];
  }
  const changes = matchByKey(oldTypes, newTypes, "type");
  const lines = changes.shared.flatMap(([old, current]) => {
    const oldDifferences = recordsOf(old["differences"]);
    const newDifferences = recordsOf(current["differences"]);
    if (oldDifferences === undefined || newDifferences === undefined) {
      return [];
    }
    const type = readableName(current["type"]) ?? "a doc type";
    const inner = matchByKey(oldDifferences, newDifferences, "dimension");
    return inner.shared.flatMap(([a, b]) =>
      entryLines(`${String(b["dimension"])} (${type} docs)`, a, b),
    );
  });
  return [addedRemovedLine("doc types", changes), ...lines].filter(
    (line) => line !== undefined,
  );
}

function totalsLines(before: unknown, after: unknown): string[] {
  if (!isRecord(before) || !isRecord(after)) {
    return [];
  }
  const lines: string[] = [];
  for (const [key, value] of Object.entries(after)) {
    if (!/^[A-Za-z][A-Za-z0-9]*$/.test(key)) {
      continue;
    }
    const words = key.replace(/[A-Z]/g, (letter) => ` ${letter.toLowerCase()}`);
    const change = numberChange(words, before[key], value);
    if (change !== undefined) {
      lines.push(`report: ${change}`);
    }
  }
  return lines;
}

function sectionLines(before: unknown, after: unknown): string[] {
  const oldItems = recordsOf(before);
  const newItems = recordsOf(after);
  if (oldItems === undefined || newItems === undefined) {
    return [];
  }
  const changes = matchByKey(oldItems, newItems, "name");
  const changed =
    changes.added +
    changes.removed +
    changes.shared.filter(([a, b]) => a["docs"] !== b["docs"]).length;
  return changed === 0
    ? []
    : [
        `report: ${plural(changed, "common section changed", "common sections changed")}.`,
      ];
}

// The "strip" helpers remove everything the lines above already report, so
// that what is left shows whether anything else in the report changed.

const ENTRY_FIELDS = ["status", "winner", "totalObservations", "docs"];

function omitFields(item: JsonRecord, fields: readonly string[]): JsonRecord {
  return Object.fromEntries(
    Object.entries(item).filter(([key, value]) => {
      const simple =
        typeof value === "number" ||
        typeof value === "string" ||
        value === null;
      return !(fields.includes(key) && simple);
    }),
  );
}

function withoutFields(item: unknown, fields: readonly string[]): unknown {
  return isRecord(item) ? omitFields(item, fields) : item;
}

/** Keeps only items whose key is also present on the other side. */
function sharedItems(
  items: unknown,
  other: unknown,
  field: string,
  strip: (item: unknown, otherItem: unknown) => unknown,
): unknown {
  const mine = recordsOf(items);
  const theirs = recordsOf(other);
  if (!Array.isArray(items) || mine === undefined || theirs === undefined) {
    return items;
  }
  const otherByKey = indexBy(theirs, field);
  return mine
    .filter((item) => otherByKey.has(String(item[field])))
    .map((item) => strip(item, otherByKey.get(String(item[field]))));
}

function stripDocType(item: unknown, other: unknown): unknown {
  if (!isRecord(item) || !isRecord(other)) {
    return item;
  }
  return {
    ...item,
    differences: sharedItems(
      item["differences"],
      other["differences"],
      "dimension",
      (entry) => withoutFields(entry, ENTRY_FIELDS),
    ),
  };
}

function stripReport(report: unknown, other: unknown): unknown {
  if (!isRecord(report) || !isRecord(other)) {
    return report;
  }
  const repo = report["repo"];
  const otherRepo = other["repo"];
  const totals = isRecord(report["totals"])
    ? Object.fromEntries(
        Object.entries(report["totals"]).filter(
          ([, value]) => typeof value !== "number",
        ),
      )
    : report["totals"];
  const strippedRepo =
    isRecord(repo) && isRecord(otherRepo)
      ? {
          ...repo,
          dimensions: sharedItems(
            repo["dimensions"],
            otherRepo["dimensions"],
            "dimension",
            (entry) => withoutFields(entry, ENTRY_FIELDS),
          ),
          commonSections: sharedItems(
            repo["commonSections"],
            otherRepo["commonSections"],
            "name",
            (entry) => withoutFields(entry, ["docs", "share"]),
          ),
        }
      : repo;
  return {
    ...omitFields(report, ["conventionCount"]),
    totals,
    repo: strippedRepo,
    docTypes: sharedItems(
      report["docTypes"],
      other["docTypes"],
      "type",
      stripDocType,
    ),
  };
}

function reportLines(before: unknown, after: unknown): string[] {
  if (isDeepStrictEqual(before, after)) {
    return [];
  }
  const lines: string[] = [];
  if (isRecord(before) && isRecord(after)) {
    lines.push(...totalsLines(before["totals"], after["totals"]));
    const count = numberChange(
      "convention count",
      before["conventionCount"],
      after["conventionCount"],
    );
    if (count !== undefined) {
      lines.push(`report: ${count}`);
    }
    const oldRepo = before["repo"];
    const newRepo = after["repo"];
    if (isRecord(oldRepo) && isRecord(newRepo)) {
      lines.push(
        ...dimensionLines(oldRepo["dimensions"], newRepo["dimensions"]),
      );
    }
    lines.push(...docTypeLines(before["docTypes"], after["docTypes"]));
    if (isRecord(oldRepo) && isRecord(newRepo)) {
      lines.push(
        ...sectionLines(oldRepo["commonSections"], newRepo["commonSections"]),
      );
    }
  }
  const rest = !isDeepStrictEqual(
    stripReport(before, after),
    stripReport(after, before),
  );
  if (rest || lines.length === 0) {
    lines.push("report: other details changed.");
  }
  return lines;
}

function flagTotals(checks: readonly unknown[]): Map<string, number> {
  const totals = new Map<string, number>();
  for (const check of checks) {
    const result = isRecord(check) ? check["result"] : undefined;
    const pages = isRecord(result) ? recordsOf(result["pages"]) : undefined;
    const flags = (pages ?? []).flatMap(
      (page) => recordsOf(page["flags"]) ?? [],
    );
    for (const flag of flags) {
      const id = flag["checkId"];
      if (typeof id === "string") {
        totals.set(id, (totals.get(id) ?? 0) + 1);
      }
    }
  }
  return totals;
}

function flagLines(
  before: readonly unknown[],
  after: readonly unknown[],
): string[] {
  const oldTotals = flagTotals(before);
  const newTotals = flagTotals(after);
  const ids = [...new Set([...oldTotals.keys(), ...newTotals.keys()])].sort();
  const lines: string[] = [];
  for (const id of ids) {
    const oldCount = oldTotals.get(id) ?? 0;
    const newCount = newTotals.get(id) ?? 0;
    if (oldCount !== newCount) {
      lines.push(
        `${id}: ${formatCount(oldCount)} to ${formatCount(newCount)} flags`,
      );
    }
  }
  return lines;
}

function checkLines(before: unknown, after: unknown): string[] {
  if (isDeepStrictEqual(before, after)) {
    return [];
  }
  const oldPages = recordsOf(before);
  const newPages = recordsOf(after);
  if (
    !Array.isArray(before) ||
    !Array.isArray(after) ||
    oldPages === undefined ||
    newPages === undefined
  ) {
    return ["checks: other details changed."];
  }
  const changes = matchByKey(oldPages, newPages, "file");
  const lines: string[] = [];
  if (changes.added > 0) {
    lines.push(
      `checks: ${plural(changes.added, "page", "pages")} added to the sample.`,
    );
  }
  if (changes.removed > 0) {
    lines.push(
      `checks: ${plural(changes.removed, "page", "pages")} dropped from the sample.`,
    );
  }
  lines.push(...flagLines(before, after));
  const different = changes.shared.filter(
    ([a, b]) => !isDeepStrictEqual(a["result"], b["result"]),
  ).length;
  if (different > 0) {
    lines.push(
      `checks: ${plural(different, "page has", "pages have")} a different result.`,
    );
  }
  const exitCodes = changes.shared.filter(
    ([a, b]) => a["exitCode"] !== b["exitCode"],
  ).length;
  if (exitCodes > 0) {
    lines.push(
      `checks: ${plural(exitCodes, "page has", "pages have")} a different exit code.`,
    );
  }
  if (lines.length === 0) {
    lines.push("checks: other details changed.");
  }
  return lines;
}

function capLines(lines: readonly string[]): readonly string[] {
  if (lines.length <= MAX_DIFFERENCE_LINES) {
    return lines;
  }
  const kept = lines.slice(0, MAX_DIFFERENCE_LINES - 1);
  const more = lines.length - kept.length;
  return [...kept, `...and ${formatCount(more)} more differences.`];
}

function describeDifferences(
  approved: CorpusSnapshot,
  current: CorpusSnapshot,
): string[] {
  const lines: string[] = [];
  if (approved.commit !== current.commit) {
    lines.push(
      `${current.corpus}: the corpus commit changed (${approved.commit.slice(0, 7)} to ${current.commit.slice(0, 7)}), so every count may change.`,
    );
  }
  lines.push(...reportLines(approved.report, current.report));
  lines.push(...checkLines(approved.checks, current.checks));
  if (lines.length === 0) {
    lines.push(`${current.corpus}: other details changed.`);
  }
  return lines;
}

/** Compares an approved snapshot with a fresh one, in plain English. */
export function compareSnapshots(
  approved: CorpusSnapshot | undefined,
  current: CorpusSnapshot,
): SnapshotDifference {
  const corpus = current.corpus;
  if (approved === undefined) {
    return {
      corpus,
      same: false,
      count: 1,
      lines: [`${corpus}: no approved snapshot yet.`],
    };
  }
  if (isDeepStrictEqual(approved, current)) {
    return { corpus, same: true, count: 0, lines: [] };
  }
  const all = describeDifferences(approved, current);
  return { corpus, same: false, count: all.length, lines: capLines(all) };
}
