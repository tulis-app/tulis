/**
 * Small text edits to a YAML file, made at the places the parser reports, so
 * that everything else stays as the team wrote it. The new text is parsed
 * again and must hold the old data with the one wanted change, or the edit is
 * given up.
 */
import { isDeepStrictEqual } from "node:util";
import { isAlias, isMap, isNode, isScalar, isSeq } from "yaml";
import type { Node, Pair, YAMLMap, YAMLSeq } from "yaml";
import { parseYaml, parseYamlDocument } from "./parse-yaml.js";
import type { ParsedYamlDocument, YamlPath } from "./parse-yaml.js";

export type YamlChange =
  /** Replaces the value at `path`. */
  | { readonly kind: "set"; readonly path: YamlPath; readonly value: string }
  /**
   * Adds a key to the map at `path`: after the key `after` when the map has it,
   * first when `after` is null or not there, last when it is left out.
   */
  | {
      readonly kind: "add";
      readonly path: YamlPath;
      readonly key: string;
      readonly value: string;
      readonly after?: string | null;
    }
  /** Adds a map at the end of the top-level list `key`, made when missing. */
  | {
      readonly kind: "append";
      readonly key: string;
      readonly entry: readonly (readonly [string, string])[];
    }
  /** Takes out a key of a map, or an entry of a list. */
  | { readonly kind: "remove"; readonly path: YamlPath };

const BOM = String.fromCodePoint(0xfeff);
/** How far a new list's entries are set in from their key. */
const INDENT = 2;

/** The text being edited, without its byte order mark. */
interface Source {
  readonly text: string;
  readonly eol: string;
  readonly indentSeq: boolean;
}

/** True when nothing about the node ties it to another part of the file. */
function isPlainNode(node: unknown): boolean {
  if (!isNode(node)) return true;
  if (isAlias(node)) return false;
  return node.anchor === undefined && node.tag === undefined;
}

/** True when the node and everything in it is free of anchors and aliases. */
function isSelfContained(node: unknown): boolean {
  if (!isPlainNode(node)) return false;
  if (isMap(node)) {
    return node.items.every(
      (pair) => isSelfContained(pair.key) && isSelfContained(pair.value),
    );
  }
  return !isSeq(node) || node.items.every(isSelfContained);
}

function pairOf(map: YAMLMap, key: string): Pair | undefined {
  return map.items.find((pair) => isScalar(pair.key) && pair.key.value === key);
}

/**
 * The collection at `path`, reached through block collections only, none of
 * them tied to another part of the file; undefined otherwise.
 */
function blockAt(root: unknown, path: YamlPath): YAMLMap | YAMLSeq | undefined {
  let node = root;
  for (const segment of [...path, undefined]) {
    if (!isMap(node) && !isSeq(node)) return undefined;
    if (!isPlainNode(node) || node.flow === true) return undefined;
    if (segment === undefined) return node;
    if (isMap(node)) {
      node = pairOf(node, String(segment))?.value;
    } else {
      node = node.items[Number(segment)];
    }
  }
  return undefined;
}

function lineStart(text: string, offset: number): number {
  return text.lastIndexOf("\n", offset - 1) + 1;
}

/** The place just after the line that holds the character before `end`. */
function lineEnd(text: string, end: number): number {
  const found = text.indexOf("\n", Math.max(0, end - 1));
  return found === -1 ? text.length : found + 1;
}

/** Where the node's own content ends, with no comment or blank line after it. */
function contentEnd(node: unknown): number {
  if (!isNode(node)) return 0;
  if ((isMap(node) || isSeq(node)) && node.flow !== true) {
    const last: unknown = node.items.at(-1);
    if (isMap(node)) {
      const pair = node.items.at(-1);
      return Math.max(contentEnd(pair?.key), contentEnd(pair?.value));
    }
    return contentEnd(last);
  }
  return node.range?.[1] ?? 0;
}

function insertLines(
  { text, eol }: Source,
  at: number,
  lines: readonly string[],
): string {
  // A last line with no line break keeps the file without one.
  if (at === text.length && text !== "" && !text.endsWith("\n")) {
    return `${text}${eol}${lines.join(eol)}`;
  }
  return `${text.slice(0, at)}${lines.join(eol)}${eol}${text.slice(at)}`;
}

/** Takes out the whole lines from `start` to `stop`. */
function removeLines({ text }: Source, start: number, stop: number): string {
  let from = start;
  if (stop === text.length && !text.endsWith("\n") && start > 0) {
    from -= text.slice(0, start).endsWith("\r\n") ? 2 : 1;
  }
  return text.slice(0, from) + text.slice(stop);
}

/** True when the value reads back as the same text with no quotes around it. */
function readsPlain(value: string): boolean {
  try {
    return isDeepStrictEqual(parseYaml(`k: ${value}\n`).value, { k: value });
  } catch {
    return false;
  }
}

/** The value as YAML, in the quoting `old` has. */
function written(value: string, old?: unknown): string {
  const type = isScalar(old) ? old.type : undefined;
  if (type === "QUOTE_SINGLE") return `'${value.replaceAll("'", "''")}'`;
  if (type !== "QUOTE_DOUBLE" && readsPlain(value)) return value;
  // JSON's double quotes are YAML's too.
  return JSON.stringify(value);
}

function setValue(
  source: Source,
  root: unknown,
  change: Extract<YamlChange, { kind: "set" }>,
): string | undefined {
  const { text } = source;
  const map = blockAt(root, change.path.slice(0, -1));
  if (!isMap(map)) return undefined;
  const pair = pairOf(map, String(change.path.at(-1)));
  const old: unknown = pair?.value;
  if (!isNode(old) || !isNode(pair?.key) || !isSelfContained(old)) {
    return undefined;
  }
  const [start, end] = old.range ?? [];
  const keyEnd = pair.key.range?.[1];
  if (start === undefined || end === undefined || keyEnd === undefined) {
    return undefined;
  }
  if (isScalar(old) && old.type?.startsWith("BLOCK_") === true) {
    return undefined;
  }
  if (text.slice(start, end).includes("\n")) return undefined;
  if (start === end) {
    // No value yet: it goes right after the colon.
    const colon = text.indexOf(":", keyEnd);
    if (colon === -1) return undefined;
    return `${text.slice(0, colon + 1)} ${written(change.value)}${text.slice(colon + 1)}`;
  }
  return text.slice(0, start) + written(change.value, old) + text.slice(end);
}

function addKey(
  source: Source,
  root: unknown,
  change: Extract<YamlChange, { kind: "add" }>,
): string | undefined {
  const { text } = source;
  const line = `${change.key}: ${written(change.value)}`;
  // A file with comments only, or nothing.
  if (root === null && change.path.length === 0) {
    return insertLines(source, text.length, [line]);
  }
  const map = blockAt(root, change.path);
  if (!isMap(map)) return undefined;
  const [first] = map.items;
  const firstStart = isNode(first?.key) ? first.key.range?.[0] : undefined;
  if (firstStart === undefined) return undefined;
  const column = firstStart - lineStart(text, firstStart);
  const indented = `${" ".repeat(column)}${line}`;
  const after =
    change.after === undefined
      ? map.items.at(-1)
      : change.after === null
        ? undefined
        : pairOf(map, change.after);
  if (after === undefined) {
    // First, which in a list's entry would have to take the dash along.
    if (text.slice(lineStart(text, firstStart), firstStart).trim() !== "") {
      return undefined;
    }
    return insertLines(source, lineStart(text, firstStart), [indented]);
  }
  const end = Math.max(contentEnd(after.key), contentEnd(after.value));
  return insertLines(source, lineEnd(text, end), [indented]);
}

/** The column of the dash before a list's entry. */
function dashColumn(text: string, item: unknown): number | undefined {
  const start = isNode(item) ? item.range?.[0] : undefined;
  if (start === undefined) return undefined;
  const dash = text.slice(0, start).trimEnd().length - 1;
  return text.charAt(dash) === "-" ? dash - lineStart(text, dash) : undefined;
}

/** The lines of a new list entry whose dash stands in `column`. */
function entryLines(
  entry: readonly (readonly [string, string])[],
  column: number,
): string[] {
  return entry.map(([key, value], index) => {
    const lead = index === 0 ? "- " : "  ";
    return `${" ".repeat(column)}${lead}${key}: ${written(value)}`;
  });
}

/** The column the file's own top-level lists put their dashes in. */
function usualColumn(source: Source, root: unknown): number {
  if (isMap(root)) {
    for (const pair of root.items) {
      const value: unknown = pair.value;
      if (isSeq(value) && value.flow !== true) {
        const column = dashColumn(source.text, value.items[0]);
        if (column !== undefined) return column;
      }
    }
  }
  return source.indentSeq ? INDENT : 0;
}

/** The text with the empty `[]` after a key's colon taken out. */
function withoutBrackets(
  text: string,
  key: unknown,
  list: YAMLSeq,
): string | undefined {
  const keyEnd = isNode(key) ? key.range?.[1] : undefined;
  const [start, end] = list.range ?? [];
  if (keyEnd === undefined || start === undefined || end === undefined) {
    return undefined;
  }
  // Anything else in between, such as a comment, would be lost.
  return /^[ \t]*:[ \t]*\[[ \t]*\]$/.test(text.slice(keyEnd, end))
    ? text.slice(0, start).trimEnd() + text.slice(end)
    : undefined;
}

function appendEntry(
  source: Source,
  root: unknown,
  change: Extract<YamlChange, { kind: "append" }>,
): string | undefined {
  const { text } = source;
  if (root !== null && blockAt(root, []) === undefined) return undefined;
  const pair = isMap(root) ? pairOf(root, change.key) : undefined;
  if (pair === undefined) {
    const column = usualColumn(source, root);
    return insertLines(source, text.length, [
      `${change.key}:`,
      ...entryLines(change.entry, column),
    ]);
  }
  const list: unknown = pair.value;
  if (isScalar(list) && list.value === null && isPlainNode(list)) {
    const end = Math.max(contentEnd(pair.key), contentEnd(list));
    const column = usualColumn(source, root);
    return insertLines(
      source,
      lineEnd(text, end),
      entryLines(change.entry, column),
    );
  }
  if (!isSeq(list) || !isPlainNode(list)) return undefined;
  if (list.flow === true) {
    const open =
      list.items.length === 0
        ? withoutBrackets(text, pair.key, list)
        : undefined;
    if (open === undefined) return undefined;
    return insertLines(
      { ...source, text: open },
      lineEnd(open, contentEnd(pair.key)),
      entryLines(change.entry, usualColumn(source, root)),
    );
  }
  const column = dashColumn(text, list.items[0]);
  if (column === undefined) return undefined;
  return insertLines(
    source,
    lineEnd(text, contentEnd(list)),
    entryLines(change.entry, column),
  );
}

function removeEntry(
  source: Source,
  root: unknown,
  change: Extract<YamlChange, { kind: "remove" }>,
): string | undefined {
  const { text } = source;
  const parent = blockAt(root, change.path.slice(0, -1));
  const last = change.path.at(-1);
  if (isSeq(parent)) {
    const item: unknown = parent.items[Number(last)];
    const start = isNode(item) ? item.range?.[0] : undefined;
    if (start === undefined || !isSelfContained(item)) return undefined;
    const dash = text.slice(0, start).trimEnd().length - 1;
    if (text.charAt(dash) !== "-") return undefined;
    return removeLines(
      source,
      lineStart(text, dash),
      lineEnd(text, contentEnd(item)),
    );
  }
  if (!isMap(parent)) return undefined;
  const pair = pairOf(parent, String(last));
  if (pair === undefined) return undefined;
  const { key, value } = pair;
  const start = isNode(key) ? key.range?.[0] : undefined;
  if (start === undefined || !isSelfContained(value)) return undefined;
  const begin = lineStart(text, start);
  const end = Math.max(contentEnd(key), contentEnd(value));
  // A comment between the key and its first entry is about more than them.
  if (isSeq(value) && value.flow !== true) {
    const [first] = value.items;
    const until = isNode(first) ? first.range?.[0] : undefined;
    if (text.slice(contentEnd(key), until).includes("#")) return undefined;
  }
  if (text.slice(begin, start).trim() === "") {
    return removeLines(source, begin, lineEnd(text, end));
  }
  // The key stands on its entry's dash, so the next key moves up to it.
  const next = parent.items[parent.items.indexOf(pair) + 1];
  const nextStart = isNode(next?.key) ? next.key.range?.[0] : undefined;
  if (nextStart === undefined) return undefined;
  // A comment line above the next key would be lost.
  if (text.slice(lineEnd(text, end), nextStart).includes("#")) return undefined;
  return text.slice(0, start) + text.slice(nextStart);
}

function apply(
  source: Source,
  root: unknown,
  change: YamlChange,
): string | undefined {
  switch (change.kind) {
    case "set":
      return setValue(source, root, change);
    case "add":
      return addKey(source, root, change);
    case "append":
      return appendEntry(source, root, change);
    case "remove":
      return removeEntry(source, root, change);
  }
}

type Data = Record<string, unknown>;

function isData(value: unknown): value is Data {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** The old data with the change made to it, to compare with the new text. */
function changed(old: unknown, change: YamlChange): unknown {
  const data: unknown = structuredClone(old) ?? {};
  const at = (path: YamlPath): unknown =>
    path.reduce<unknown>((node, segment) => {
      if (Array.isArray(node)) return (node as unknown[])[Number(segment)];
      return isData(node) ? node[String(segment)] : undefined;
    }, data);

  if (change.kind === "append") {
    if (!isData(data)) return undefined;
    const list: unknown = data[change.key] ?? [];
    if (!Array.isArray(list)) return undefined;
    data[change.key] = [
      ...(list as unknown[]),
      Object.fromEntries(change.entry),
    ];
    return data;
  }
  if (change.kind === "add") {
    const map = at(change.path);
    if (!isData(map)) return undefined;
    map[change.key] = change.value;
    return data;
  }
  const parent = at(change.path.slice(0, -1));
  const last = change.path.at(-1);
  if (Array.isArray(parent)) {
    if (change.kind !== "remove") return undefined;
    parent.splice(Number(last), 1);
    // A list with nothing left reads as no value.
    if (parent.length === 0) {
      const outer = at(change.path.slice(0, -2));
      if (isData(outer)) outer[String(change.path.at(-2))] = null;
    }
    return data;
  }
  if (!isData(parent)) return undefined;
  if (change.kind === "set") {
    parent[String(last)] = change.value;
  } else {
    Reflect.deleteProperty(parent, String(last));
  }
  // A file with nothing left in it reads as nothing.
  return Object.keys(data as Data).length === 0 ? null : data;
}

/**
 * The text with the one change made, or undefined when it can't be made
 * safely. `maxBytes` bounds both the old text and the new one.
 */
export function spliceYaml(
  text: string,
  change: YamlChange,
  maxBytes: number,
): string | undefined {
  const bom = text.startsWith(BOM) ? BOM : "";
  const body = text.slice(bom.length);
  try {
    const parsed: ParsedYamlDocument = parseYamlDocument(body, { maxBytes });
    const source: Source = {
      text: body,
      eol: parsed.lineEnding,
      indentSeq: parsed.indentSeq,
    };
    const root: Node | null = parsed.document.contents;
    const next = apply(source, root, change);
    if (next === undefined) return undefined;
    const after = parseYaml(next, { maxBytes }).value;
    return isDeepStrictEqual(after, changed(parsed.value, change))
      ? bom + next
      : undefined;
  } catch {
    // A text that can't be parsed, before or after, is never written.
    return undefined;
  }
}
