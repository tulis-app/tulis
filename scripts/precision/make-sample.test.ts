import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { createTestRepo, type TestRepo } from "@tulis/testkit";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { SnapshotCorpus } from "../snapshots/snapshot-types.ts";
import {
  lineTextOf,
  makeCorpusSample,
  type MakeSampleOptions,
} from "./make-sample.ts";
import { MAX_LINE_TEXT_CHARS, type CorpusSample } from "./precision-types.ts";

const PLANTED = "Zebra crossings need patient drivers";
const REPO_URL = "https://github.com/example/docs";

function doc(heading: string): string {
  return `# Guide\n\nThis page explains one topic.\n\n## ${heading}\n\nText about ${PLANTED.toLowerCase()}.\n`;
}

const FILES: Record<string, string> = {
  "docs/one.md": doc("Getting started"),
  "docs/two.md": doc("Basic setup"),
  "docs/three.md": doc("Daily usage"),
  "docs/four.md": doc("Common problems"),
  "docs/five.md": doc("Further reading"),
  "docs/six.md": doc("Release notes"),
  "docs/odd.md": doc("Getting Started With Everything"),
  "docs/odd2.md": doc("Release Notes And Changes"),
  "readme.md": "# Not a doc page\n",
};

// Other test files make copies in the shared temp folder at the same time (the
// snapshot test counts them), so this file points the temp folder at its own
// private one. Each Vitest worker has its own environment.
const TEMP_VARIABLES = ["TMPDIR", "TEMP", "TMP"] as const;
const savedTemp = TEMP_VARIABLES.map((name) => process.env[name]);
let privateTemp = "";

function useOwnTempFolder(): void {
  privateTemp = mkdtempSync(join(tmpdir(), "tulis-precision-test-"));
  for (const name of TEMP_VARIABLES) {
    process.env[name] = privateTemp;
  }
}

function restoreTempFolder(): void {
  for (const [index, name] of TEMP_VARIABLES.entries()) {
    const saved = savedTemp[index];
    if (saved === undefined) {
      Reflect.deleteProperty(process.env, name);
    } else {
      process.env[name] = saved;
    }
  }
  rmSync(privateTemp, { recursive: true, force: true });
}

let repo: TestRepo;
let corpus: SnapshotCorpus;
let corporaDir: string;
let commit: string;
let first: CorpusSample;
let second: CorpusSample;
const logs: string[] = [];
let leftovers: string[] = [];

function options(extra: Partial<MakeSampleOptions> = {}): MakeSampleOptions {
  return { corpus, corporaDir, repoUrl: REPO_URL, ...extra };
}

beforeAll(async () => {
  repo = await createTestRepo();
  commit = await repo.commit({ message: "docs", files: FILES });
  corpus = {
    // createTestRepo always names its folder "repo", so that is the name.
    name: basename(repo.dir),
    docsPath: "docs",
    configYaml: 'version: 1\ninclude:\n  - "docs/**/*.md"\n',
  };
  corporaDir = dirname(repo.dir);
  useOwnTempFolder();
  first = await makeCorpusSample(options({ log: (line) => logs.push(line) }));
  leftovers = readdirSync(privateTemp);
  second = await makeCorpusSample(options());
}, 60_000);

afterAll(() => {
  // Runs even when beforeAll failed; cleanup must not be skipped if one throws.
  try {
    restoreTempFolder();
  } finally {
    repo.cleanup();
  }
});

describe("makeCorpusSample", () => {
  it("records the corpus, commit, pages and flags found", () => {
    expect(first.info).toEqual({
      name: corpus.name,
      commit,
      docs: 8,
      flagsFound: 2,
    });
    expect(first.flags).toHaveLength(2);
  });

  it("fills in every field of a picked flag", () => {
    const keys = first.flags.map((flag) => flag.key);
    expect(keys).toEqual([...keys].sort());
    const odd = first.flags.find((flag) => flag.file === "docs/odd.md");
    expect(odd).toMatchObject({
      corpus: corpus.name,
      file: "docs/odd.md",
      line: 5,
      checkId: "heading.case.h2plus",
      name: "Lower heading case",
      lineText: "## Getting Started With Everything",
      found: "title",
      expected: "sentence",
      counts: [
        { value: "sentence", docs: 6 },
        { value: "title", docs: 1 },
      ],
      examples: [
        { file: "docs/five.md", line: 5, text: "Further reading" },
        { file: "docs/four.md", line: 5, text: "Common problems" },
      ],
      link: `https://github.com/example/docs/blob/${commit}/docs/odd.md?plain=1#L5`,
    });
    expect(odd?.key).toMatch(/^[0-9a-f]{16}$/);
  });

  it("keeps each flag's confidence and level", () => {
    expect(first.flags.length).toBeGreaterThan(0);
    for (const flag of first.flags) {
      expect(flag.confidence).toBeGreaterThanOrEqual(0);
      expect(flag.confidence).toBeLessThanOrEqual(1);
      expect(["strong", "hint"]).toContain(flag.level);
    }
  });

  it("gives the same result on a second run", () => {
    expect(second).toEqual(first);
  });

  it("removes the copy afterwards", () => {
    expect(leftovers).toEqual([]);
  });

  it("writes progress lines and no doc text", () => {
    expect(logs).toEqual([
      `${corpus.name}: found 8 docs, checking 8 pages`,
      expect.stringMatching(/^repo: indexed in \d+\.\d s$/),
      `${corpus.name}: 2 flags on 2 pages, picked 2`,
    ]);
    for (const line of logs) {
      expect(line).not.toContain("Zebra");
      expect(line).not.toContain("patient");
      expect(line).not.toContain("Getting");
    }
  });

  it("flags: 1 picks the lowest key", async () => {
    const one = await makeCorpusSample(options({ flags: 1 }));
    expect(one.info.flagsFound).toBe(2);
    expect(one.flags).toEqual([first.flags[0]]);
  });

  it("pages limits the pages checked", async () => {
    const lines: string[] = [];
    const few = await makeCorpusSample(
      options({ pages: 1, log: (line) => lines.push(line) }),
    );
    expect(few.info.docs).toBe(1);
    expect(few.info.flagsFound).toBeLessThanOrEqual(1);
    expect(lines[0]).toBe(`${corpus.name}: found 8 docs, checking 1 pages`);
  });
});

describe("lineTextOf", () => {
  it("trims each line and joins the lines with one space", () => {
    const page = "a\n  one  \r\n\ttwo\t\nz\n";
    expect(lineTextOf(page, 2, 3)).toBe("one two");
  });

  it("reads one line when start and end are the same", () => {
    expect(lineTextOf("a\nb\nc\n", 2, 2)).toBe("b");
  });

  it("keeps text at the limit and cuts longer text with three dots", () => {
    expect(lineTextOf("x".repeat(MAX_LINE_TEXT_CHARS), 1, 1)).toBe(
      "x".repeat(MAX_LINE_TEXT_CHARS),
    );
    expect(lineTextOf("x".repeat(MAX_LINE_TEXT_CHARS + 1), 1, 1)).toBe(
      `${"x".repeat(MAX_LINE_TEXT_CHARS)}...`,
    );
  });

  it("never splits a surrogate pair when it cuts", () => {
    const emoji = String.fromCodePoint(0x1f600);
    const text = "x".repeat(MAX_LINE_TEXT_CHARS - 1) + emoji + "tail";
    const cut = lineTextOf(text, 1, 1);
    expect(cut).toBe(`${"x".repeat(MAX_LINE_TEXT_CHARS - 1)}...`);
    const whole = "x".repeat(MAX_LINE_TEXT_CHARS - 2) + emoji + "tail";
    expect(lineTextOf(whole, 1, 1)).toBe(
      `${"x".repeat(MAX_LINE_TEXT_CHARS - 2)}${emoji}...`,
    );
  });
});
