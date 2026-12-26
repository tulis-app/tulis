// Builds the house style report of a folder for the editor. Runs in the
// worker.
import {
  buildIndex,
  buildReportBlocks,
  cleanReportText,
  createHouseStyleReport,
  type ReportBlock as BuiltBlock,
  type ReportPart as BuiltPart,
} from "@tulis/pena";
import type { FolderTurns } from "./folder-turns.js";
import { isBlobId, isPath } from "./message-parts.js";
import type { WorkerSetup } from "./messages.js";
import { failed, failureIn, openFolder } from "./open-folder.js";
import {
  MAX_REPORT_BLOCKS,
  MAX_REPORT_ENTRIES,
  MAX_REPORT_PARTS,
  MAX_REPORT_TEXT,
  type ReportBlock,
  type ReportOutcome,
  type ReportPart,
} from "./report-messages.js";

export const CUT_NOTE =
  "The rest is left out here. Run tulis report --format markdown to see it all.";

export interface ReportBuilder {
  /** Never rejects. */
  build(folder: string): Promise<ReportOutcome>;
}

/** The blob of each doc, by its path from the repo's root. */
type Blobs = ReadonlyMap<string, string>;

/** Words from the repo are made safe to show; ours are left as they are. */
function shown(text: string, fixed: true | undefined): string {
  return (fixed === true ? text : cleanReportText(text)).slice(
    0,
    MAX_REPORT_TEXT,
  );
}

function toPart(part: BuiltPart, blobs: Blobs): ReportPart {
  if ("text" in part) return { text: shown(part.text, part.fixed) };
  if ("code" in part) return { code: shown(part.code, part.fixed) };
  const { file, line } = part.example;
  const blob = blobs.get(file);
  // Without the doc's ID there is nothing to open, so it is words only.
  return isBlobId(blob) && isPath(file)
    ? { example: { file, line, blob } }
    : { text: shown(`${file} line ${String(line)}`, undefined) };
}

function toBlock(block: BuiltBlock, blobs: Blobs): ReportBlock {
  const parts = (from: readonly BuiltPart[]): ReportPart[] =>
    from.map((part) => toPart(part, blobs));
  switch (block.kind) {
    case "heading":
      return { ...block, parts: parts(block.parts) };
    case "paragraph":
      return { kind: block.kind, parts: parts(block.parts) };
    case "list":
      return { kind: block.kind, items: block.items.map(parts) };
    case "table":
      return {
        kind: block.kind,
        header: block.header.map(parts),
        rows: block.rows.map((row) => row.map(parts)),
      };
  }
}

interface Size {
  parts: number;
  entries: number;
}

function partCount(cells: readonly (readonly ReportPart[])[]): number {
  return cells.reduce((sum, cell) => sum + cell.length, 0);
}

function sizeOf(block: ReportBlock): Size {
  switch (block.kind) {
    case "heading":
    case "paragraph":
      return { parts: block.parts.length, entries: 0 };
    case "list":
      return { parts: partCount(block.items), entries: block.items.length };
    case "table":
      return {
        parts: block.rows.reduce(
          (sum, row) => sum + partCount(row),
          partCount(block.header),
        ),
        entries: block.rows.length,
      };
  }
}

type Table = Extract<ReportBlock, { kind: "table" }>;
/** A table whose rows can be taken from the end. */
type Shortened = Omit<Table, "rows"> & {
  readonly rows: Table["rows"][number][];
};

/**
 * The blocks as they are when a message can hold them. When it can't, whole
 * table rows go from the end, and a last paragraph says so.
 */
export function fitReport(blocks: readonly ReportBlock[]): ReportBlock[] {
  let count = blocks.length;
  const size = { parts: 0, entries: 0 };
  for (const block of blocks) {
    const { parts, entries } = sizeOf(block);
    size.parts += parts;
    size.entries += entries;
  }
  const fits = (room: number): boolean =>
    count <= MAX_REPORT_BLOCKS - room &&
    size.parts <= MAX_REPORT_PARTS - room &&
    size.entries <= MAX_REPORT_ENTRIES;
  if (fits(0)) return [...blocks];

  // Undefined marks a block that was taken out.
  const kept: (Exclude<ReportBlock, Table> | Shortened | undefined)[] =
    blocks.map((block) =>
      block.kind === "table" ? { ...block, rows: [...block.rows] } : block,
    );
  const drop = (index: number): void => {
    const block = kept[index];
    if (block === undefined) return;
    const { parts, entries } = sizeOf(block);
    size.parts -= parts;
    size.entries -= entries;
    count -= 1;
    kept[index] = undefined;
  };
  let table = kept.length - 1;
  let last = kept.length - 1;
  // Room is left for the note, one block of one part.
  while (!fits(1)) {
    while (table >= 0 && kept[table]?.kind !== "table") table -= 1;
    const block = kept[table];
    if (block?.kind === "table") {
      const row = block.rows.pop();
      if (row !== undefined) {
        size.parts -= partCount(row);
        size.entries -= 1;
      }
      if (block.rows.length === 0) drop(table);
    } else {
      // No table is left to shorten.
      drop(last);
      last -= 1;
    }
  }
  return [
    ...kept.filter((block) => block !== undefined),
    { kind: "paragraph", parts: [{ text: CUT_NOTE }] },
  ];
}

/** Never rejects. */
async function buildOnce(
  setup: WorkerSetup,
  folder: string,
): Promise<ReportOutcome> {
  try {
    const opened = await openFolder(setup, folder);
    if (opened === undefined) {
      return failed("not-a-repo");
    }
    const { runner, config, groups } = opened.repo;
    const index = await buildIndex({ runner, config, groups });
    const report = await createHouseStyleReport({
      runner,
      groups,
      index,
      config,
    });
    const blobs = new Map(index.docs.map((doc) => [doc.path, doc.blobId]));
    const blocks = buildReportBlocks(report).map((block) =>
      toBlock(block, blobs),
    );
    return { kind: "report", blocks: fitReport(blocks) };
  } catch (error) {
    return failureIn(setup, folder, error);
  }
}

export function createReportBuilder(
  setup: WorkerSetup,
  turns: FolderTurns,
): ReportBuilder {
  return {
    build: (folder) => turns.run(folder, () => buildOnce(setup, folder)),
  };
}
