/**
 * The house style report as Markdown for people. All text from the repo is
 * escaped (see markdown-escape.ts); the rest is wording fixed here.
 */
import { buildReportBlocks, type ReportBlock } from "./report-blocks.js";
import type { HouseStyleReport } from "./report-model.js";
import { partsMarkdown } from "./report-parts.js";

export { REPORT_ONLY_SENTENCES } from "./report-blocks.js";

/** "| a | b |" for a table's row. */
function rowMarkdown(cells: readonly string[]): string {
  return `| ${cells.join(" | ")} |`;
}

function blockMarkdown(block: ReportBlock): string {
  switch (block.kind) {
    case "heading":
      return `${"#".repeat(block.level)} ${partsMarkdown(block.parts, false)}`;
    case "paragraph":
      return partsMarkdown(block.parts, false);
    case "list":
      return block.items
        .map((item) => `- ${partsMarkdown(item, false)}`)
        .join("\n");
    case "table":
      return [
        rowMarkdown(block.header.map((cell) => partsMarkdown(cell))),
        rowMarkdown(block.header.map(() => "---")),
        ...block.rows.map((row) =>
          rowMarkdown(row.map((cell) => partsMarkdown(cell))),
        ),
      ].join("\n");
  }
}

export function renderReportMarkdown(
  report: HouseStyleReport,
  options: { readonly now?: Date } = {},
): string {
  const text = buildReportBlocks(report, options)
    .map(blockMarkdown)
    .join("\n\n");
  return (
    text
      .split("\n")
      .map((line) => line.trimEnd())
      .join("\n") + "\n"
  );
}
