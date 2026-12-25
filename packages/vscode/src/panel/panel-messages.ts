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
      /** The flag at the cursor, by its place in the list. */
      readonly current: number | undefined;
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
  | { readonly kind: "go"; readonly list: number; readonly index: number };

/** The most flags the panel lists. */
export const MAX_PANEL_FLAGS = 1_000;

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

export function parseToPanel(value: unknown): ToPanel | undefined {
  if (typeof value !== "object" || value === null || !("kind" in value)) {
    return undefined;
  }
  if (value.kind === "flags") {
    return parseList(value);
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
  if (value.kind !== "go" || !("list" in value) || !("index" in value)) {
    return undefined;
  }
  const { list, index } = value;
  return isCount(list) && isCount(index)
    ? { kind: "go", list, index }
    : undefined;
}
