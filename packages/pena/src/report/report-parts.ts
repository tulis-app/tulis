/**
 * The pieces the report's words are made of, and how each is written in
 * Markdown. A piece is taken to hold text from the repo unless it says it is
 * fixed wording of ours, so that whatever is not marked is escaped.
 */
import {
  codeSpan,
  escapeMarkdownText,
  markdownLink,
  safeCodeSpan,
} from "./markdown-escape.js";

export type ReportPart =
  | { readonly text: string; readonly fixed?: true }
  | { readonly code: string; readonly fixed?: true }
  /** A line of a doc on prod; `line` counts from 1. */
  | { readonly example: { readonly file: string; readonly line: number } };

/** Words of ours. */
export function words(text: string): ReportPart {
  return { text, fixed: true };
}

/** `inTable` says that the code stands in a table cell. */
function partMarkdown(part: ReportPart, inTable: boolean): string {
  if ("example" in part) {
    const { file, line } = part.example;
    return markdownLink(`${file} line ${String(line)}`, file, line);
  }
  const fixed = part.fixed === true;
  if ("code" in part) {
    return fixed ? codeSpan(part.code) : safeCodeSpan(part.code, inTable);
  }
  return fixed ? part.text : escapeMarkdownText(part.text);
}

export function partsMarkdown(
  parts: readonly ReportPart[],
  inTable = true,
): string {
  return parts.map((part) => partMarkdown(part, inTable)).join("");
}

/** The words with no markup and nothing escaped. */
export function partsPlain(parts: readonly ReportPart[]): string {
  return parts
    .map((part) => {
      if ("example" in part) return "";
      return "code" in part ? part.code : part.text;
    })
    .join("");
}
