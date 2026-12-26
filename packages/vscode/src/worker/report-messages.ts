// The messages about the house style report, and the checks made on each one
// as it arrives. Only other message files are imported here, because the file
// VS Code loads first uses it too.
import {
  isBlobId,
  isCount,
  isPath,
  parseFailed,
  parseList,
  type Failed,
} from "./message-parts.js";

/** Asks for the house style report of a folder. */
export interface ReportRequest {
  readonly kind: "report";
  readonly id: number;
  readonly folder: string;
}

/** A line of a doc on the main branch. */
export interface ReportExample {
  /** From the repo's root, with forward slashes. */
  readonly file: string;
  /** Counts from 1. */
  readonly line: number;
  /** The git ID of the doc's text on the main branch. */
  readonly blob: string;
}

/** A piece of the report's words. All of it can hold words from the repo. */
export type ReportPart =
  | { readonly text: string }
  | { readonly code: string }
  | { readonly example: ReportExample };

export type ReportBlock =
  | {
      readonly kind: "heading";
      readonly level: 1 | 2 | 3;
      readonly parts: readonly ReportPart[];
    }
  | { readonly kind: "paragraph"; readonly parts: readonly ReportPart[] }
  | {
      readonly kind: "list";
      readonly items: readonly (readonly ReportPart[])[];
    }
  | {
      readonly kind: "table";
      readonly header: readonly (readonly ReportPart[])[];
      /** Each row has as many cells as the header. */
      readonly rows: readonly (readonly (readonly ReportPart[])[])[];
    };

export type ReportOutcome =
  { readonly kind: "report"; readonly blocks: readonly ReportBlock[] } | Failed;

export interface ReportReply {
  readonly kind: "report-reply";
  readonly id: number;
  readonly outcome: ReportOutcome;
}

/** The longest text one part holds. */
export const MAX_REPORT_TEXT = 1_000;
export const MAX_REPORT_BLOCKS = 2_000;
/** The most parts in all blocks together. */
export const MAX_REPORT_PARTS = 50_000;
/** The most table rows and list items in all, some of which have no part. */
export const MAX_REPORT_ENTRIES = 50_000;
const MAX_REPORT_COLUMNS = 10;

function isText(value: unknown): value is string {
  return typeof value === "string" && value.length <= MAX_REPORT_TEXT;
}

function parseExample(value: unknown): ReportExample | undefined {
  if (
    typeof value !== "object" ||
    value === null ||
    !("file" in value) ||
    !("line" in value) ||
    !("blob" in value)
  ) {
    return undefined;
  }
  const { file, line, blob } = value;
  return isPath(file) && isCount(line) && line > 0 && isBlobId(blob)
    ? { file, line, blob }
    : undefined;
}

function parsePart(value: unknown): ReportPart | undefined {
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

/** Reads blocks, keeping count of what the limits are about. */
function blockParser(): (value: unknown) => ReportBlock | undefined {
  let parts = 0;
  let entries = 0;

  function parseParts(value: unknown): ReportPart[] | undefined {
    const read = parseList(value, MAX_REPORT_PARTS - parts, parsePart);
    parts += read?.length ?? 0;
    return read;
  }

  function parseEntries<T>(
    value: unknown,
    parse: (entry: unknown) => T | undefined,
  ): T[] | undefined {
    const read = parseList(value, MAX_REPORT_ENTRIES - entries, parse);
    entries += read?.length ?? 0;
    return read;
  }

  function parseTable(value: object): ReportBlock | undefined {
    if (!("header" in value) || !("rows" in value)) return undefined;
    const header = parseList(value.header, MAX_REPORT_COLUMNS, parseParts);
    if (header === undefined) return undefined;
    const rows = parseEntries(value.rows, (row) => {
      const cells = parseList(row, header.length, parseParts);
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
      const items =
        "items" in value ? parseEntries(value.items, parseParts) : undefined;
      return items === undefined ? undefined : { kind, items };
    }
    const read = "parts" in value ? parseParts(value.parts) : undefined;
    if (read === undefined) return undefined;
    if (kind === "paragraph") return { kind, parts: read };
    if (kind !== "heading" || !("level" in value)) return undefined;
    const { level } = value;
    return level === 1 || level === 2 || level === 3
      ? { kind, level, parts: read }
      : undefined;
  };
}

export function parseReportOutcome(value: unknown): ReportOutcome | undefined {
  if (typeof value !== "object" || value === null || !("kind" in value)) {
    return undefined;
  }
  if (value.kind === "failed") return parseFailed(value);
  if (value.kind !== "report" || !("blocks" in value)) return undefined;
  const blocks = parseList(value.blocks, MAX_REPORT_BLOCKS, blockParser());
  return blocks === undefined ? undefined : { kind: "report", blocks };
}
