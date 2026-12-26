// The messages between the extension and the report's page, and the checks
// made on each one as it arrives. Nothing is imported here, because both sides
// use it.

/** A button that opens the doc an example is from. */
export interface PageExample {
  /** Its place in the report, which is all the page sends back. */
  readonly index: number;
  /** Such as "search.md line 13". */
  readonly label: string;
  /** The doc's path from the repo's root. */
  readonly path: string;
}

/** A piece of the report's words. All of it can hold words from the repo. */
export type PagePart =
  | { readonly text: string }
  | { readonly code: string }
  | { readonly example: PageExample };

export type PageBlock =
  | {
      readonly kind: "heading";
      readonly level: 1 | 2 | 3;
      readonly parts: readonly PagePart[];
    }
  | { readonly kind: "paragraph"; readonly parts: readonly PagePart[] }
  | {
      readonly kind: "list";
      readonly items: readonly (readonly PagePart[])[];
    }
  | {
      readonly kind: "table";
      readonly header: readonly (readonly PagePart[])[];
      readonly rows: readonly (readonly (readonly PagePart[])[])[];
    };

/** `folder` is the folder's address, which the page keeps for a restart. */
export type ToReport =
  /** Words in place of a report. */
  | {
      readonly kind: "message";
      readonly folder: string;
      readonly text: string;
    }
  | {
      readonly kind: "report";
      readonly folder: string;
      /** A new number for each report sent, so an old click can be told apart. */
      readonly report: number;
      readonly blocks: readonly PageBlock[];
    };

export type FromReport =
  /** The page has loaded and can take messages. */
  | { readonly kind: "ready" }
  /** The page has drawn a report. */
  | { readonly kind: "shown"; readonly report: number }
  /** The writer chose an example. */
  | {
      readonly kind: "example";
      readonly report: number;
      readonly example: number;
    };

export const MAX_PAGE_TEXT = 1_000;
export const MAX_ADDRESS = 65_536;
export const MAX_PAGE_BLOCKS = 2_000;
/** The most parts, table rows and list items in all. */
const MAX_PAGE_PIECES = 100_000;
const MAX_COLUMNS = 10;

function isText(value: unknown): value is string {
  return typeof value === "string" && value.length <= MAX_PAGE_TEXT;
}

function isCount(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

/** Every item read, or undefined if the list or any item is wrong. */
function parseItems<T>(
  value: unknown,
  most: number,
  parse: (item: unknown) => T | undefined,
): T[] | undefined {
  if (!Array.isArray(value) || value.length > most) return undefined;
  const parsed: T[] = [];
  for (const item of value as readonly unknown[]) {
    const result = parse(item);
    if (result === undefined) return undefined;
    parsed.push(result);
  }
  return parsed;
}

function parseExample(value: unknown): PageExample | undefined {
  if (
    typeof value !== "object" ||
    value === null ||
    !("index" in value) ||
    !("label" in value) ||
    !("path" in value)
  ) {
    return undefined;
  }
  const { index, label, path } = value;
  return isCount(index) && isText(label) && isText(path)
    ? { index, label, path }
    : undefined;
}

function parsePart(value: unknown): PagePart | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  if ("text" in value) {
    return isText(value.text) ? { text: value.text } : undefined;
  }
  if ("code" in value) {
    return isText(value.code) ? { code: value.code } : undefined;
  }
  if (!("example" in value)) return undefined;
  const example = parseExample(value.example);
  return example === undefined ? undefined : { example };
}

/** Reads blocks, keeping count of how much they hold in all. */
function blockParser(): (value: unknown) => PageBlock | undefined {
  let pieces = 0;

  function counted<T>(
    value: unknown,
    parse: (item: unknown) => T | undefined,
  ): T[] | undefined {
    const read = parseItems(value, MAX_PAGE_PIECES - pieces, parse);
    pieces += read?.length ?? 0;
    return read;
  }

  const parts = (value: unknown) => counted(value, parsePart);

  function parseTable(value: object): PageBlock | undefined {
    if (!("header" in value) || !("rows" in value)) return undefined;
    const header = parseItems(value.header, MAX_COLUMNS, parts);
    if (header === undefined) return undefined;
    const rows = counted(value.rows, (row) => {
      const cells = parseItems(row, header.length, parts);
      return cells?.length === header.length ? cells : undefined;
    });
    return rows === undefined ? undefined : { kind: "table", header, rows };
  }

  return (value) => {
    if (typeof value !== "object" || value === null || !("kind" in value)) {
      return undefined;
    }
    const { kind } = value;
    if (kind === "table") return parseTable(value);
    if (kind === "list") {
      const items = "items" in value ? counted(value.items, parts) : undefined;
      return items === undefined ? undefined : { kind, items };
    }
    const read = "parts" in value ? parts(value.parts) : undefined;
    if (read === undefined) return undefined;
    if (kind === "paragraph") return { kind, parts: read };
    if (kind !== "heading" || !("level" in value)) return undefined;
    const { level } = value;
    return level === 1 || level === 2 || level === 3
      ? { kind, level, parts: read }
      : undefined;
  };
}

export function parseToReport(value: unknown): ToReport | undefined {
  if (
    typeof value !== "object" ||
    value === null ||
    !("kind" in value) ||
    !("folder" in value)
  ) {
    return undefined;
  }
  const { kind, folder } = value;
  if (typeof folder !== "string" || folder.length > MAX_ADDRESS) {
    return undefined;
  }
  if (kind === "message") {
    return "text" in value && isText(value.text)
      ? { kind, folder, text: value.text }
      : undefined;
  }
  if (kind !== "report" || !("report" in value) || !("blocks" in value)) {
    return undefined;
  }
  const { report } = value;
  const blocks = parseItems(value.blocks, MAX_PAGE_BLOCKS, blockParser());
  return isCount(report) && blocks !== undefined
    ? { kind, folder, report, blocks }
    : undefined;
}

export function parseFromReport(value: unknown): FromReport | undefined {
  if (typeof value !== "object" || value === null || !("kind" in value)) {
    return undefined;
  }
  if (value.kind === "ready") return { kind: "ready" };
  if (value.kind === "shown") {
    return "report" in value && isCount(value.report)
      ? { kind: "shown", report: value.report }
      : undefined;
  }
  if (
    value.kind !== "example" ||
    !("report" in value) ||
    !("example" in value)
  ) {
    return undefined;
  }
  const { report, example } = value;
  return isCount(report) && isCount(example)
    ? { kind: "example", report, example }
    : undefined;
}
