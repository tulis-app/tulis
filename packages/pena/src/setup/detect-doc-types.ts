import { DEFAULT_CONFIG } from "../config/config-defaults.js";
import { isDocTypeName } from "../doc-types/doc-type-name.js";
import { createDocTypeResolver } from "../doc-types/resolve-doc-type.js";
import { openBlobReader } from "../git/blob-reader.js";
import type { GitRunner } from "../git/git-runner.js";
import { comparePaths, type DocFile } from "../indexer/list-docs.js";
import {
  MAX_FRONTMATTER_BYTES,
  readFrontmatter,
} from "../markdown/frontmatter-data.js";
import { parseMarkdown } from "../markdown/parse-markdown.js";
import {
  countNames,
  includeGlobs,
  type DetectedDocTypes,
} from "./setup-model.js";

/** Frontmatter keys that may hold a page's type, best first. */
const TYPE_KEYS: readonly string[] = [
  "content_type",
  "contentType",
  "content-type",
  "doc_type",
  "docType",
  "doc-type",
  "page_type",
  "pageType",
  "page-type",
  "topic_type",
  "topicType",
  "topic-type",
  "type",
];
const MIN_TYPES = 2;
const MAX_TYPES = 20;

const BYTE_ORDER_MARK = String.fromCodePoint(0xfeff);
const FENCE = /^(---|\+\+\+)[ \t]*\r?$/;

/** The valid type values one page has, by key. */
type PageValues = ReadonlyMap<string, string>;

const NO_VALUES: PageValues = new Map();

/**
 * The frontmatter block at the top of a page, fences included, or undefined
 * when there is none that ends within MAX_FRONTMATTER_BYTES.
 */
export function leadingBlock(content: Buffer): string | undefined {
  const whole = content.length <= MAX_FRONTMATTER_BYTES;
  const text = content.subarray(0, MAX_FRONTMATTER_BYTES).toString("utf8");
  let start = text.startsWith(BYTE_ORDER_MARK) ? 1 : 0;
  let opening: string | undefined;
  while (start < text.length) {
    const newline = text.indexOf("\n", start);
    // A last line with no ending may have been cut short.
    if (newline === -1 && !whole) {
      return undefined;
    }
    const end = newline === -1 ? text.length : newline;
    const fence = FENCE.exec(text.slice(start, end))?.[1];
    if (opening === undefined) {
      if (fence === undefined) {
        return undefined;
      }
      opening = fence;
    } else if (fence === opening) {
      return text.slice(0, end + 1);
    }
    start = end + 1;
  }
  return undefined;
}

function pageValues(content: Buffer): PageValues {
  const block = leadingBlock(content);
  if (block === undefined) {
    return NO_VALUES;
  }
  const parsed = parseMarkdown(block, "markdown");
  if (parsed.kind !== "parsed" || parsed.frontmatter === undefined) {
    return NO_VALUES;
  }
  const { fields } = readFrontmatter(parsed.frontmatter);
  const values = new Map<string, string>();
  for (const key of TYPE_KEYS) {
    const value = fields.get(key)?.trim();
    if (value !== undefined && isDocTypeName(value)) {
      values.set(key, value);
    }
  }
  return values;
}

/** One entry for each page, in order. A blob shared by pages is read once. */
async function readPageValues(
  runner: GitRunner,
  pages: readonly DocFile[],
): Promise<readonly PageValues[]> {
  if (pages.length === 0) {
    return [];
  }
  const reader = openBlobReader(runner, {
    maxBlobBytes: DEFAULT_CONFIG.maxFileSize,
  });
  try {
    const byBlob = new Map<string, PageValues>();
    const all: PageValues[] = [];
    for (const page of pages) {
      let values = byBlob.get(page.blobId);
      if (values === undefined) {
        const blob = await reader.read(page.blobId);
        values = blob.kind === "content" ? pageValues(blob.content) : NO_VALUES;
        byBlob.set(page.blobId, values);
      }
      all.push(values);
    }
    return all;
  } finally {
    await reader.close();
  }
}

function countTypes(
  names: Iterable<string | undefined>,
): DetectedDocTypes["types"] {
  return [...countNames(names)]
    .map(([type, docs]) => ({ type, docs }))
    .sort((a, b) => b.docs - a.docs || comparePaths(a.type, b.type));
}

/**
 * The first key that at least half of the pages have, with from 2 to 20
 * different values, or undefined when no key does.
 */
export function pickFrontmatterTypes(
  pages: readonly PageValues[],
): DetectedDocTypes | undefined {
  for (const key of TYPE_KEYS) {
    const types = countTypes(pages.map((values) => values.get(key)));
    const withValue = types.reduce((sum, type) => sum + type.docs, 0);
    if (
      withValue * 2 >= pages.length &&
      types.length >= MIN_TYPES &&
      types.length <= MAX_TYPES
    ) {
      return { from: "frontmatter", key, types };
    }
  }
  return undefined;
}

/** Types from the first folder below the docs folder. */
function folderTypes(
  pages: readonly DocFile[],
  docsFolder: string | undefined,
): DetectedDocTypes {
  const resolver = createDocTypeResolver({
    include: includeGlobs(docsFolder),
    docTypes: DEFAULT_CONFIG.docTypes,
  });
  const types = countTypes(
    pages.map((page) => {
      const docType = resolver.resolve(page.path, undefined);
      return docType.from === "none" ? undefined : docType.type;
    }),
  );
  return {
    from: types.length === 0 ? "none" : "folders",
    key: undefined,
    types,
  };
}

/** How the kept pages say what type they are: a frontmatter key, or folders. */
export async function detectDocTypes(
  runner: GitRunner,
  pages: readonly DocFile[],
  docsFolder: string | undefined,
): Promise<DetectedDocTypes> {
  return (
    pickFrontmatterTypes(await readPageValues(runner, pages)) ??
    folderTypes(pages, docsFolder)
  );
}
