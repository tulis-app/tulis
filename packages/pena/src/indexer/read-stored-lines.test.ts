import {
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { writeBlobEntry } from "../cache/blob-entries.js";
import { createCacheKey } from "../cache/cache-key.js";
import { openCache, type OpenCache } from "../cache/open-cache.js";
import { storedLineKey } from "../checker/evidence-model.js";
import type { Observation } from "../extract/observation.js";
import type { AnalysedDoc, SkippedAnalysis } from "./doc-analysis.js";
import { readStoredLines } from "./read-stored-lines.js";

const ANALYSED = "a".repeat(40);
const SKIPPED = "b".repeat(40);
const DAMAGED = "c".repeat(40);
const MISSING = "d".repeat(40);
const SETTLED = "e".repeat(40);
const TEMPLATED = "f".repeat(40);

let root: string;
let cache: OpenCache;

function observation(
  dimension: string,
  value: string,
  line: number,
  text: string,
): Observation {
  return {
    dimension,
    value,
    range: { start: line * 10, end: line * 10 + 3 },
    line,
    text,
  };
}

function analysis(
  observations: readonly Observation[],
  titleHeadings: AnalysedDoc["titleHeadings"] = [],
): AnalysedDoc {
  return {
    kind: "analysed",
    syntax: "mdx",
    frontmatter: undefined,
    observations,
    titleHeadings,
    wordCase: [],
    wordForms: [],
    problems: [],
    templates: [],
  };
}

const H2 = "heading.case.h2plus";
const FENCE = "code.fence";

beforeAll(async () => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "tulis-stored-lines-")));
  cache = await openCache({ gitCommonDir: root }, createCacheKey([]));
  await writeBlobEntry(
    cache,
    ANALYSED,
    analysis([
      observation(H2, "sentence", 3, "Next steps"),
      observation(H2, "title", 5, "Plugin Hook Names"),
      observation(H2, "title", 9, "Rate Limit Table"),
      observation(FENCE, "backtick", 12, "```sh"),
    ]),
  );
  const skipped: SkippedAnalysis = {
    kind: "skipped",
    syntax: "markdown",
    reason: "invalid-mdx",
    message: "Bad",
    line: 1,
    column: 1,
  };
  await writeBlobEntry(cache, SKIPPED, skipped);
  await writeBlobEntry(
    cache,
    SETTLED,
    analysis(
      [
        observation(H2, "title", 2, "Open Acme"),
        observation(H2, "title", 6, "Plugin Hook Names"),
      ],
      [
        { observation: 0, keys: ["acme"] },
        { observation: 1, keys: ["hook", "plugin"] },
      ],
    ),
  );
  await writeBlobEntry(cache, TEMPLATED, {
    ...analysis([]),
    templates: [
      ["Open the {CODE} now", 2, [], 10, 30],
      ["Open Acme now please", 4, [5, 9], 40, 60],
      ["Open the {CODE} now", 8, [], 80, 100],
      ["Other words in here", 9, [], 120, 140],
    ],
  });
  // A damaged entry: a file that is not an entry.
  await writeBlobEntry(cache, DAMAGED, analysis([]));
  const folder = join(root, "tulis", "cache", "blobs", DAMAGED.slice(0, 2));
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, `${DAMAGED}.json`), "{ not json");
});

afterAll(() => {
  rmSync(root, { recursive: true, force: true });
});

const NONE: ReadonlySet<string> = new Set();

describe("readStoredLines", () => {
  it("returns the syntax and the first observation of each wanted key", async () => {
    const wanted = new Set([
      storedLineKey(H2, "title"),
      storedLineKey(FENCE, "backtick"),
    ]);
    const result = await readStoredLines(cache, ANALYSED, wanted, NONE);
    expect(result?.syntax).toBe("mdx");
    expect([...(result?.lines ?? [])]).toEqual([
      [storedLineKey(H2, "title"), { line: 5, text: "Plugin Hook Names" }],
      [storedLineKey(FENCE, "backtick"), { line: 12, text: "```sh" }],
    ]);
  });

  it("keeps only wanted keys", async () => {
    const result = await readStoredLines(
      cache,
      ANALYSED,
      new Set([storedLineKey(H2, "sentence")]),
      NONE,
    );
    expect([...(result?.lines.keys() ?? [])]).toEqual([
      storedLineKey(H2, "sentence"),
    ]);
  });

  it("finds nothing for a key that is not wanted or not stored", async () => {
    const result = await readStoredLines(
      cache,
      ANALYSED,
      new Set([storedLineKey(H2, "missing-value")]),
      NONE,
    );
    expect(result?.lines.size).toBe(0);
  });

  it("settles heading case with the proper nouns it is given", async () => {
    const wanted = new Set([storedLineKey(H2, "title")]);
    const key = storedLineKey(H2, "title");
    const without = await readStoredLines(cache, SETTLED, wanted, NONE);
    expect(without?.lines.get(key)).toEqual({ line: 2, text: "Open Acme" });
    const settled = await readStoredLines(
      cache,
      SETTLED,
      wanted,
      new Set(["acme"]),
    );
    expect(settled?.lines.get(key)).toEqual({
      line: 6,
      text: "Plugin Hook Names",
    });
  });

  it("resolves undefined for a skipped analysis", async () => {
    expect(
      await readStoredLines(
        cache,
        SKIPPED,
        new Set([storedLineKey(H2, "title")]),
        NONE,
      ),
    ).toBeUndefined();
  });

  it("resolves undefined for a missing entry", async () => {
    expect(
      await readStoredLines(
        cache,
        MISSING,
        new Set([storedLineKey(H2, "title")]),
        NONE,
      ),
    ).toBeUndefined();
  });

  it("resolves undefined for a damaged entry", async () => {
    expect(
      await readStoredLines(
        cache,
        DAMAGED,
        new Set([storedLineKey(H2, "title")]),
        NONE,
      ),
    ).toBeUndefined();
  });
});

describe("readStoredLines templates", () => {
  const productNames = new Set(["acme"]);
  const wantedTexts = new Map([
    ["Open the {CODE} now", "hash-code"],
    ["Open {PRODUCT} now please", "hash-product"],
    ["Never stored here", "hash-absent"],
  ]);

  it("keeps the first stored sentence of each wanted settled template", async () => {
    const result = await readStoredLines(cache, TEMPLATED, NONE, NONE, {
      hashByText: wantedTexts,
      productNames,
    });
    expect([...(result?.templates ?? [])]).toEqual([
      ["hash-code", { line: 2, start: 10, end: 30 }],
      ["hash-product", { line: 4, start: 40, end: 60 }],
    ]);
  });

  it("settles with the product names it is given", async () => {
    const result = await readStoredLines(cache, TEMPLATED, NONE, NONE, {
      hashByText: wantedTexts,
      productNames: new Set(),
    });
    expect([...(result?.templates?.keys() ?? [])]).toEqual(["hash-code"]);
  });

  it("gives no templates when none are wanted", async () => {
    const asked = await readStoredLines(cache, TEMPLATED, NONE, NONE, {
      hashByText: new Map(),
      productNames,
    });
    const notAsked = await readStoredLines(cache, TEMPLATED, NONE, NONE);
    expect(asked?.templates).toBeUndefined();
    expect(notAsked?.templates).toBeUndefined();
  });
});
