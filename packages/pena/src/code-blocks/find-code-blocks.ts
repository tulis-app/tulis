import type { Parent, Root, RootContent } from "mdast";
import type { SourceRange } from "../markdown/ignored-ranges.js";
import { isIgnored, nodeRange, walkTree } from "../extract/tree-walk.js";
import type { PreparedDoc } from "../prepare/prepare-doc.js";

export type CodeFence = "backticks" | "tildes" | "indented";

export type BlockBefore =
  /** The previous sibling is a paragraph: its last non-blank source line, trimmed, at most the last 300 characters. */
  | { readonly kind: "text"; readonly lastLine: string }
  /**
   * The previous sibling is a code node (lang normalised as for CodeBlock).
   * `onlyLine` is its one non-blank line, trimmed, when it has exactly one of
   * at most 300 characters; otherwise undefined.
   */
  | {
      readonly kind: "code";
      readonly lang: string | undefined;
      readonly onlyLine: string | undefined;
    };

const LEAD_IN_CAP = 300;

export interface CodeBlock {
  readonly fence: CodeFence;
  /** node.lang as written; null, undefined and "" become undefined. */
  readonly lang: string | undefined;
  /** node.value, the content without the fences. */
  readonly value: string;
  readonly range: SourceRange;
  /** The node right before this block in the same parent, when it is a paragraph or a code block. */
  readonly before: BlockBefore | undefined;
}

function normaliseLang(lang: string | null | undefined): string | undefined {
  return lang === null || lang === undefined || lang === "" ? undefined : lang;
}

function isSpaceCode(code: number): boolean {
  return (
    code === 32 ||
    code === 9 ||
    code === 10 ||
    code === 13 ||
    code === 11 ||
    code === 12
  );
}

/** The last non-blank line of source[range], trimmed, at most its last 300 characters. */
function lastLineOf(source: string, range: SourceRange): string {
  let end = Math.min(range.end, source.length);
  while (end > range.start && isSpaceCode(source.charCodeAt(end - 1))) {
    end -= 1;
  }
  if (end <= range.start) return "";
  const lineStart = Math.max(
    source.lastIndexOf("\n", end - 1) + 1,
    range.start,
  );
  return source.slice(Math.max(lineStart, end - LEAD_IN_CAP), end).trim();
}

/** The only non-blank line of a code value, trimmed, when it is short enough. */
function onlyLineOf(value: string): string | undefined {
  let found: string | undefined;
  let lineStart = 0;
  while (lineStart <= value.length) {
    const newline = value.indexOf("\n", lineStart);
    const lineEnd = newline === -1 ? value.length : newline;
    const line = value.slice(lineStart, lineEnd).trim();
    if (line !== "") {
      if (found !== undefined) return undefined;
      found = line;
    }
    if (newline === -1) break;
    lineStart = newline + 1;
  }
  return found !== undefined && found.length <= LEAD_IN_CAP ? found : undefined;
}

function describeBefore(
  source: string,
  previous: Root | RootContent | undefined,
): BlockBefore | undefined {
  if (previous === undefined) return undefined;
  if (previous.type === "code") {
    return {
      kind: "code",
      lang: normaliseLang(previous.lang),
      onlyLine: onlyLineOf(previous.value),
    };
  }
  if (previous.type === "paragraph") {
    const range = nodeRange(previous);
    if (range === undefined) return undefined;
    return { kind: "text", lastLine: lastLineOf(source, range) };
  }
  return undefined;
}

/** Skips at most 3 spaces from offset, then looks for three backticks or tildes. */
export function codeFence(source: string, offset: number): CodeFence {
  let i = offset;
  while (i < offset + 3 && source[i] === " ") {
    i += 1;
  }
  const three = source.slice(i, i + 3);
  if (three === "```") return "backticks";
  if (three === "~~~") return "tildes";
  return "indented";
}

const cache = new WeakMap<PreparedDoc, readonly CodeBlock[]>();

function findUncached(doc: PreparedDoc): CodeBlock[] {
  const blocks: CodeBlock[] = [];
  // Where the last lookup stopped in each parent, so finding a child's
  // position never rescans from the start (the walk goes in order).
  const positions = new Map<Parent, number>();
  walkTree(doc, (node, parent) => {
    if (node.type !== "code") {
      return undefined;
    }
    let previous: Root | RootContent | undefined;
    if (parent !== undefined) {
      const index = parent.children.indexOf(node, positions.get(parent) ?? 0);
      if (index > 0) {
        previous = parent.children[index - 1];
      }
      if (index >= 0) {
        positions.set(parent, index);
      }
    }
    const range = nodeRange(node);
    if (range === undefined || isIgnored(doc, range)) {
      return undefined;
    }
    blocks.push({
      fence: codeFence(doc.parsed.source, range.start),
      lang: normaliseLang(node.lang),
      value: node.value,
      range,
      before: describeBefore(doc.parsed.source, previous),
    });
    return undefined;
  });
  return blocks;
}

/** The code blocks of a doc in document order, ignored ones dropped. Cached per doc. */
export function findCodeBlocks(doc: PreparedDoc): readonly CodeBlock[] {
  let found = cache.get(doc);
  if (found === undefined) {
    found = findUncached(doc);
    cache.set(doc, found);
  }
  return found;
}
