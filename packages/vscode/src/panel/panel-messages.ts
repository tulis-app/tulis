// The messages between the extension and the side panel's page, and the checks
// made on each one as it arrives. Nothing is imported here, because both sides
// use it.

/** One labelled line of a flag, such as "You wrote" and the words. */
export interface PanelRow {
  readonly label: string;
  readonly text: string;
}

/** A flag as the panel lists it. All of it can hold words from the page or the repo. */
export interface PanelFlag {
  readonly name: string;
  /** The level and the place, such as "Strong · line 8". */
  readonly about: string;
  readonly rows: readonly PanelRow[];
}

/** One place in the docs that follows the house style. */
export interface PanelExample {
  /** The file's name and line, such as "search.md:13". */
  readonly place: string;
  /** The file's folder, "" for the repo's root. */
  readonly folder: string;
  readonly text: string;
}

/** What the open flag shows below its rows. */
export interface PanelEvidence {
  /** The words on the button that fixes the flag; undefined when there is no fix. */
  readonly apply: string | undefined;
  /** How many docs write it each way. Not shown when there are no rows. */
  readonly counts: {
    readonly heading: string;
    readonly rows: readonly PanelRow[];
  };
  readonly examples: {
    readonly heading: string;
    /** Shown when there are no lines (yet), such as "Finding examples...". */
    readonly note: string | undefined;
    readonly lines: readonly PanelExample[];
  };
}

export type ToPanel =
  /** Shown in place of a list, when there is no result to list. */
  | { readonly kind: "message"; readonly text: string }
  | {
      readonly kind: "flags";
      /** A new number for each list sent, so an old click can be told apart. */
      readonly list: number;
      /** The page's file name. */
      readonly page: string;
      readonly summary: string;
      /** Set when there are more flags than the panel lists. */
      readonly note: string | undefined;
      readonly flags: readonly PanelFlag[];
      /** The flag at the cursor, by its place in the list. It is the open one. */
      readonly current: number | undefined;
    }
  /** Fills in the open flag. Sent again when something in it changed. */
  | {
      readonly kind: "evidence";
      readonly list: number;
      readonly index: number;
      readonly evidence: PanelEvidence;
    }
  /** The cursor moved, and the list did not change. */
  | {
      readonly kind: "current";
      readonly list: number;
      readonly current: number | undefined;
    };

export type FromPanel =
  /** The page has loaded and can take messages. Sent again each time it loads. */
  | { readonly kind: "ready" }
  /** The writer chose a flag. */
  | { readonly kind: "go"; readonly list: number; readonly index: number }
  /** The writer asked for a flag's fix. */
  | { readonly kind: "apply"; readonly list: number; readonly index: number }
  /** The writer chose one of a flag's examples. */
  | {
      readonly kind: "open";
      readonly list: number;
      readonly index: number;
      readonly example: number;
    };

/** The most flags the panel lists. */
export const MAX_PANEL_FLAGS = 1_000;
/** The most counts one flag shows. */
export const MAX_COUNT_ROWS = 5;
/** The most examples one flag shows. */
export const MAX_EXAMPLE_LINES = 5;

// The longest text a message may hold, and the most rows one flag may have.
const MAX_TEXT_LENGTH = 1_000;
const MAX_ROWS = 4;

function isText(value: unknown): value is string {
  return typeof value === "string" && value.length <= MAX_TEXT_LENGTH;
}

function isCount(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

function parseRow(value: unknown): PanelRow | undefined {
  if (
    typeof value !== "object" ||
    value === null ||
    !("label" in value) ||
    !("text" in value)
  ) {
    return undefined;
  }
  const { label, text } = value;
  return isText(label) && isText(text) ? { label, text } : undefined;
}

/** Every item read, or undefined if the list or any item is wrong. */
function parseItems<T>(
  value: unknown,
  most: number,
  parse: (item: unknown) => T | undefined,
): T[] | undefined {
  if (!Array.isArray(value) || value.length > most) {
    return undefined;
  }
  const items: readonly unknown[] = value;
  const parsed: T[] = [];
  for (const item of items) {
    const result = parse(item);
    if (result === undefined) {
      return undefined;
    }
    parsed.push(result);
  }
  return parsed;
}

function parseFlag(value: unknown): PanelFlag | undefined {
  if (
    typeof value !== "object" ||
    value === null ||
    !("name" in value) ||
    !("about" in value) ||
    !("rows" in value)
  ) {
    return undefined;
  }
  const { name, about } = value;
  const rows = parseItems(value.rows, MAX_ROWS, parseRow);
  if (!isText(name) || !isText(about) || !rows || rows.length === 0) {
    return undefined;
  }
  return { name, about, rows };
}

function parseList(value: object): ToPanel | undefined {
  if (
    !("list" in value) ||
    !("page" in value) ||
    !("summary" in value) ||
    !("flags" in value)
  ) {
    return undefined;
  }
  const { list, page, summary } = value;
  // A key that holds undefined can be dropped on the way.
  const note = "note" in value ? value.note : undefined;
  const current = "current" in value ? value.current : undefined;
  const flags = parseItems(value.flags, MAX_PANEL_FLAGS, parseFlag);
  if (!isCount(list) || !isText(page) || !isText(summary) || !flags) {
    return undefined;
  }
  if (note !== undefined && !isText(note)) {
    return undefined;
  }
  if (current !== undefined && !(isCount(current) && current < flags.length)) {
    return undefined;
  }
  return { kind: "flags", list, page, summary, note, flags, current };
}

function parseExample(value: unknown): PanelExample | undefined {
  if (
    typeof value !== "object" ||
    value === null ||
    !("place" in value) ||
    !("folder" in value) ||
    !("text" in value)
  ) {
    return undefined;
  }
  const { place, folder, text } = value;
  return isText(place) && isText(folder) && isText(text)
    ? { place, folder, text }
    : undefined;
}

function parseCounts(value: unknown): PanelEvidence["counts"] | undefined {
  if (
    typeof value !== "object" ||
    value === null ||
    !("heading" in value) ||
    !("rows" in value)
  ) {
    return undefined;
  }
  const { heading } = value;
  const rows = parseItems(value.rows, MAX_COUNT_ROWS, parseRow);
  return isText(heading) && rows ? { heading, rows } : undefined;
}

function parseExamples(value: unknown): PanelEvidence["examples"] | undefined {
  if (
    typeof value !== "object" ||
    value === null ||
    !("heading" in value) ||
    !("lines" in value)
  ) {
    return undefined;
  }
  const { heading } = value;
  const note = "note" in value ? value.note : undefined;
  const lines = parseItems(value.lines, MAX_EXAMPLE_LINES, parseExample);
  if (!isText(heading) || !lines) {
    return undefined;
  }
  if (note !== undefined && !isText(note)) {
    return undefined;
  }
  return { heading, note, lines };
}

function parseEvidence(value: unknown): PanelEvidence | undefined {
  if (
    typeof value !== "object" ||
    value === null ||
    !("counts" in value) ||
    !("examples" in value)
  ) {
    return undefined;
  }
  const apply = "apply" in value ? value.apply : undefined;
  const counts = parseCounts(value.counts);
  const examples = parseExamples(value.examples);
  if (!counts || !examples) {
    return undefined;
  }
  if (apply !== undefined && !(isText(apply) && apply !== "")) {
    return undefined;
  }
  return { apply, counts, examples };
}

function parseOpenFlag(value: object): ToPanel | undefined {
  if (!("list" in value) || !("index" in value) || !("evidence" in value)) {
    return undefined;
  }
  const { list, index } = value;
  const evidence = parseEvidence(value.evidence);
  return isCount(list) && isCount(index) && evidence
    ? { kind: "evidence", list, index, evidence }
    : undefined;
}

export function parseToPanel(value: unknown): ToPanel | undefined {
  if (typeof value !== "object" || value === null || !("kind" in value)) {
    return undefined;
  }
  if (value.kind === "flags") {
    return parseList(value);
  }
  if (value.kind === "evidence") {
    return parseOpenFlag(value);
  }
  if (value.kind === "message") {
    return "text" in value && isText(value.text)
      ? { kind: "message", text: value.text }
      : undefined;
  }
  if (value.kind !== "current" || !("list" in value)) {
    return undefined;
  }
  const { list } = value;
  const current = "current" in value ? value.current : undefined;
  if (!isCount(list) || (current !== undefined && !isCount(current))) {
    return undefined;
  }
  return { kind: "current", list, current };
}

export function parseFromPanel(value: unknown): FromPanel | undefined {
  if (typeof value !== "object" || value === null || !("kind" in value)) {
    return undefined;
  }
  if (value.kind === "ready") {
    return { kind: "ready" };
  }
  if (!("list" in value) || !("index" in value)) {
    return undefined;
  }
  const { list, index } = value;
  if (!isCount(list) || !isCount(index)) {
    return undefined;
  }
  if (value.kind === "go" || value.kind === "apply") {
    return { kind: value.kind, list, index };
  }
  if (value.kind !== "open" || !("example" in value)) {
    return undefined;
  }
  const { example } = value;
  return isCount(example) && example < MAX_EXAMPLE_LINES
    ? { kind: "open", list, index, example }
    : undefined;
}
