import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import type { Corpus } from "./corpus-list.ts";
import {
  MAX_HISTORY_CORPUS_LIST_BYTES,
  loadHistoryCorpusList,
  parseHistoryCorpusList,
} from "./history-corpus-list.ts";

const COMMIT = "0123456789abcdef0123456789abcdef01234567";
const CORPORA: Corpus[] = [
  {
    name: "docs",
    url: "https://example.com/docs.git",
    branch: "main",
    commit: COMMIT,
    docsPath: "docs",
  },
  {
    name: "other",
    url: "https://example.com/other.git",
    branch: "main",
    commit: COMMIT,
    docsPath: "source",
  },
];

function parse(entries: unknown[]): unknown {
  return parseHistoryCorpusList(JSON.stringify({ corpora: entries }), CORPORA);
}

function parseOne(overrides: Record<string, unknown>): unknown {
  return parse([{ name: "docs", maxDownloadMB: 10, ...overrides }]);
}

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe("parseHistoryCorpusList", () => {
  it("joins each entry with its corpus and keeps depth optional", () => {
    const result = parse([
      { name: "docs", depth: 8000, maxDownloadMB: 1000 },
      { name: "other", maxDownloadMB: 300 },
    ]);
    expect(result).toEqual([
      { corpus: CORPORA[0], depth: 8000, maxDownloadMB: 1000 },
      { corpus: CORPORA[1], depth: undefined, maxDownloadMB: 300 },
    ]);
  });

  it("refuses a name that is not in corpora.json", () => {
    expect(() => parse([{ name: "nope", maxDownloadMB: 10 }])).toThrow(
      /not an entry in corpora\.json/,
    );
  });

  it("refuses a name used twice", () => {
    expect(() =>
      parse([
        { name: "docs", maxDownloadMB: 10 },
        { name: "docs", maxDownloadMB: 10 },
      ]),
    ).toThrow(/unique/);
  });

  it.each([0, -1, 1.5, "8", null, Number.NaN])("refuses depth %s", (depth) => {
    expect(() => parseOne({ depth })).toThrow(/"depth" must be an integer/);
  });

  it("accepts depth 1", () => {
    expect(parseOne({ depth: 1 })).toEqual([
      expect.objectContaining({ depth: 1 }),
    ]);
  });

  it("refuses a missing cap", () => {
    expect(() => parse([{ name: "docs" }])).toThrow(
      /missing key "maxDownloadMB"/,
    );
  });

  it.each([0, -5, 5001, 2.5, "100", null])("refuses cap %s", (cap) => {
    expect(() => parseOne({ maxDownloadMB: cap })).toThrow(
      /"maxDownloadMB" must be an integer from 1 to 5000/,
    );
  });

  it("accepts the cap limits 1 and 5000", () => {
    expect(() => parseOne({ maxDownloadMB: 1 })).not.toThrow();
    expect(() => parseOne({ maxDownloadMB: 5000 })).not.toThrow();
  });

  it("refuses an unknown key", () => {
    expect(() => parseOne({ url: "https://evil.example" })).toThrow(
      /unknown key "url"/,
    );
    expect(() =>
      parseHistoryCorpusList(
        JSON.stringify({ corpora: [], extra: 1 }),
        CORPORA,
      ),
    ).toThrow(/unknown top-level key "extra"/);
  });

  it("refuses bad shapes", () => {
    expect(() => parseHistoryCorpusList("{", CORPORA)).toThrow(
      /not valid JSON/,
    );
    expect(() => parseHistoryCorpusList("[]", CORPORA)).toThrow(/object/);
    expect(() => parse([])).toThrow(/must not be empty/);
    expect(() => parse(["docs"])).toThrow(/must be an object/);
    expect(() => parse([{ maxDownloadMB: 1 }])).toThrow(/"name" must be/);
  });
});

describe("loadHistoryCorpusList", () => {
  it("loads the real files", () => {
    const here = (name: string): string =>
      fileURLToPath(new URL(name, import.meta.url));
    const result = loadHistoryCorpusList(
      here("./history-corpora.json"),
      here("./corpora.json"),
    );
    expect(result.map((entry) => entry.corpus.name)).toEqual([
      "kubernetes-website",
      "govuk-developer-docs",
    ]);
    expect(result[0]?.depth).toBe(8000);
    expect(result[1]?.depth).toBeUndefined();
    expect(result[0]?.maxDownloadMB).toBe(1000);
    expect(result[1]?.maxDownloadMB).toBe(300);
  });

  it("refuses an oversized file", () => {
    const dir = mkdtempSync(join(tmpdir(), "tulis-hlist-"));
    dirs.push(dir);
    const file = join(dir, "big.json");
    writeFileSync(file, " ".repeat(MAX_HISTORY_CORPUS_LIST_BYTES + 1));
    const corpora = fileURLToPath(new URL("./corpora.json", import.meta.url));
    expect(() => loadHistoryCorpusList(file, corpora)).toThrow(/larger than/);
  });
});
