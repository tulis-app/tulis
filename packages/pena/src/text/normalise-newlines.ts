const BOM = String.fromCodePoint(0xfeff);

/** Drops one leading BOM, as parseMarkdown does, and turns CRLF into LF. A lone CR is left alone, because the line numbers of Observation.line only count LF. */
export function normaliseNewlines(text: string): string {
  const withoutBom = text.startsWith(BOM) ? text.slice(BOM.length) : text;
  return withoutBom.replaceAll("\r\n", "\n");
}
