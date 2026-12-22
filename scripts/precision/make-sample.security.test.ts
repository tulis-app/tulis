import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createTestRepo } from "@tulis/testkit";
import { afterEach, describe, expect, it } from "vitest";
import type { GitRunner } from "../corpora/fetch-corpus.ts";
import { writePages } from "../snapshots/make-snapshot.ts";
import { checkOnePage, lineTextOf, parseCheckResult } from "./make-sample.ts";
import { runTulis } from "../snapshots/make-snapshot.ts";

const SECRET = "Quokka-secret-sentence";
const PAGE = "docs/a.md";

const dirs: string[] = [];

afterEach(() => {
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "tulis-precision-test-"));
  dirs.push(dir);
  return dir;
}

describe("page paths stay inside the copy", () => {
  it("refuses a page path that would escape, before git is asked", async () => {
    const root = tempDir();
    const calls: (readonly string[])[] = [];
    const git: GitRunner = (args) => {
      calls.push(args);
      return Promise.resolve("text");
    };
    await expect(
      writePages(git, join(root, "copy"), ["../outside.md"]),
    ).rejects.toThrow("not safe to use");
    expect(calls).toEqual([]);
    expect(existsSync(join(root, "outside.md"))).toBe(false);
  });

  it("control: a normal page path is written", async () => {
    const root = tempDir();
    const git: GitRunner = () => Promise.resolve("text");
    await writePages(git, root, ["docs/ok.md"]);
    expect(readFileSync(join(root, "docs", "ok.md"), "utf8")).toBe("text");
  });
});

describe("the flagged line never reads outside the page", () => {
  it("gives the lines that exist when the range runs past the end", () => {
    expect(lineTextOf("one\ntwo\n", 2, 50)).toBe("two");
    expect(lineTextOf("one\ntwo", 2, 3)).toBe("two");
  });

  it("gives empty text when the range starts past the end", () => {
    expect(lineTextOf("one\ntwo\n", 40, 41)).toBe("");
  });

  it("control: a range inside the page gives its lines", () => {
    expect(lineTextOf("one\ntwo\nthree\n", 1, 2)).toBe("one two");
  });
});

const GOOD_FLAG = {
  file: PAGE,
  range: {
    start: { line: 5, col: 1 },
    end: { line: 5, col: 9 },
  },
  checkId: "heading.case.h2plus",
  name: "Lower heading case",
  found: SECRET,
  expected: "sentence",
  confidence: 0.61,
  level: "hint",
  counts: { sentence: 6, [SECRET]: 1 },
  evidence: [{ file: "docs/b.md", line: 2, text: SECRET }],
};

function result(flag: unknown): unknown {
  return { pages: [{ checked: true, flags: [flag] }] };
}

function messageOf(json: unknown): string {
  try {
    parseCheckResult("kubernetes-website", PAGE, json);
  } catch (error) {
    return error instanceof Error ? error.message : "not an error";
  }
  return "no error";
}

describe("malformed check JSON", () => {
  it("control: a well-formed result is read", () => {
    const [flag] = parseCheckResult("c", PAGE, result(GOOD_FLAG));
    expect(flag).toMatchObject({ startLine: 5, found: SECRET });
  });

  it("gives no flags for a page that was not checked", () => {
    const json = { pages: [{ checked: false, flags: [] }] };
    expect(parseCheckResult("c", PAGE, json)).toEqual([]);
    const noList = { pages: [{ checked: false }] };
    expect(parseCheckResult("c", PAGE, noList)).toEqual([]);
  });

  it.each([
    ["a missing range", { ...GOOD_FLAG, range: undefined }, "flags[0].range"],
    [
      "a range point that is not an object",
      { ...GOOD_FLAG, range: { start: SECRET, end: SECRET } },
      "range.start",
    ],
    [
      "a line that is not a number",
      {
        ...GOOD_FLAG,
        range: { ...GOOD_FLAG.range, start: { line: SECRET, col: 1 } },
      },
      "range.start.line",
    ],
    [
      "a counts value that is not a number",
      { ...GOOD_FLAG, counts: { sentence: SECRET } },
      "flags[0].counts",
    ],
    [
      "counts that is a list",
      { ...GOOD_FLAG, counts: [SECRET] },
      "flags[0].counts",
    ],
    [
      "evidence that is not a list",
      { ...GOOD_FLAG, evidence: SECRET },
      "flags[0].evidence",
    ],
    [
      "an evidence entry without text",
      { ...GOOD_FLAG, evidence: [{ file: "docs/b.md", line: 2 }] },
      "evidence.text",
    ],
    ["a found that is not text", { ...GOOD_FLAG, found: 7 }, "flags[0].found"],
    [
      "a suggestion that is not text",
      { ...GOOD_FLAG, suggestion: { secret: SECRET } },
      "flags[0].suggestion",
    ],
    [
      "a file that is not the checked page",
      { ...GOOD_FLAG, file: SECRET },
      "flags[0].file",
    ],
  ])("refuses %s with a plain message", (_name, flag, where) => {
    const message = messageOf(result(flag));
    expect(message).toContain("kubernetes-website: the check of docs/a.md");
    expect(message).toContain(where);
    expect(message).not.toContain(SECRET);
    expect(message).not.toContain("{");
  });

  it.each([
    ["a missing confidence", undefined],
    ["a confidence that is text", SECRET],
    ["a negative confidence", -0.01],
    ["a confidence over 1", 1.01],
    ["a confidence of infinity", Number.POSITIVE_INFINITY],
    ["a confidence that is not a number", Number.NaN],
  ])("refuses %s, naming the field", (_name, confidence) => {
    const message = messageOf(result({ ...GOOD_FLAG, confidence }));
    expect(message).toContain("flags[0].confidence");
    expect(message).not.toContain(SECRET);
  });

  it.each([
    ["a missing level", undefined],
    ["a hidden level", "hidden"],
    ["a level that is not text", 3],
    ["a level in the wrong case", "Strong"],
    ["a level holding doc text", SECRET],
  ])("refuses %s, naming the field", (_name, level) => {
    const message = messageOf(result({ ...GOOD_FLAG, level }));
    expect(message).toContain("flags[0].level");
    expect(message).not.toContain(SECRET);
  });

  it("accepts the edges of the confidence range", () => {
    for (const confidence of [0, 1]) {
      const [flag] = parseCheckResult(
        "c",
        PAGE,
        result({ ...GOOD_FLAG, confidence }),
      );
      expect(flag?.confidence).toBe(confidence);
    }
  });

  it("refuses a result without a flags list or that is not an object", () => {
    expect(messageOf({ checked: true })).toContain("the result.pages");
    expect(messageOf({ pages: [] })).toContain("pages[0] is missing");
    expect(messageOf({ pages: [{ checked: true }] })).toContain(
      "pages[0].flags",
    );
    expect(messageOf(`[${SECRET}]`)).toContain("the result is missing");
    expect(messageOf(null)).toContain("the result is missing");
    expect(messageOf(`[${SECRET}]`)).not.toContain(SECRET);
  });

  it("keeps a counts key named __proto__ as a plain value", () => {
    const counts: unknown = JSON.parse('{"__proto__": 3, "sentence": 6}');
    const [flag] = parseCheckResult(
      "c",
      PAGE,
      result({ ...GOOD_FLAG, counts }),
    );
    expect(flag?.counts).toEqual([
      { value: "sentence", docs: 6 },
      { value: "__proto__", docs: 3 },
    ]);
  });
});

describe("a check that fails", () => {
  it("names the corpus and page, not doc text, when Tulis exits with 2", async () => {
    const repo = await createTestRepo();
    try {
      const root = repo.dir;
      await repo.commit({
        message: "doc",
        files: { "a.md": `# ${SECRET}\n` },
      });
      expect((await runTulis(root, ["index"])).exitCode).toBe(0);
      // Control: a page that exists is checked without an error.
      await expect(checkOnePage("c", root, "a.md")).resolves.toEqual([]);
      const error = await checkOnePage(
        "kubernetes-website",
        root,
        "gone.md",
      ).then(
        () => new Error("expected a failure"),
        (caught: unknown) => caught,
      );
      if (!(error instanceof Error)) {
        throw new Error("expected an Error");
      }
      expect(error.message).toBe(
        "kubernetes-website: tulis check of gone.md exited with code 2.",
      );
      expect(error.message).not.toContain(SECRET);
    } finally {
      repo.cleanup();
    }
  });
});
