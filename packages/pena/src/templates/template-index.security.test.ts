import { bestTime, expectLinearTime } from "@tulis/testkit";
import { describe, expect, it } from "vitest";
import {
  buildTemplateWordIndex,
  findTemplateCandidates,
} from "./template-index.js";
import {
  MAX_TEMPLATE_CANDIDATES,
  type TemplateCount,
} from "./template-types.js";
import { templateWords } from "./template-words.js";

function counts(texts: readonly string[]): Map<string, TemplateCount> {
  const map = new Map<string, TemplateCount>();
  texts.forEach((text, i) => {
    map.set("h" + String(i).padStart(6, "0"), { text, uses: 2, docs: 2 });
  });
  return map;
}

describe("word keys that match Object.prototype names", () => {
  // Edge underscores are removed, so "__proto__" becomes the key "proto".
  const names = ["__proto__", "constructor", "hasOwnProperty", "toString"];

  it("index and look up like any other word", () => {
    const texts = names.map((name) => "use " + name + " here");
    const index = buildTemplateWordIndex(counts(texts));
    expect(index.postings).toBeInstanceOf(Map);
    names.forEach((name, i) => {
      const key = templateWords(name)[0] ?? "";
      expect(index.postings.get(key)).toEqual([{ template: i, count: 1 }]);
      const found = findTemplateCandidates(index, [key], 10);
      expect(found.map((c) => c.sharedWords)).toEqual([1]);
      expect(found[0]?.text).toBe(texts[i]);
    });
  });

  it("raw prototype names in the sentence find nothing in a plain index", () => {
    const index = buildTemplateWordIndex(counts(["use here"]));
    for (const key of ["__proto__", "constructor", "toString", "valueOf"]) {
      expect(findTemplateCandidates(index, [key], 5)).toEqual([]);
    }
    expect(Object.prototype).not.toHaveProperty("polluted");
  });

  it("a Map key __proto__ is an ordinary key", () => {
    const base = buildTemplateWordIndex(counts(["x __proto__"]));
    const postings = new Map(base.postings);
    postings.set("__proto__", [{ template: 0, count: 1 }]);
    const index = { templates: base.templates, postings };
    const found = findTemplateCandidates(index, ["__proto__"], 1);
    expect(found.map((c) => c.sharedWords)).toEqual([1]);
  });

  it("repeats of the names count with min", () => {
    const index = buildTemplateWordIndex(counts(["constructor constructor"]));
    const found = findTemplateCandidates(
      index,
      ["constructor", "constructor", "constructor"],
      1,
    );
    expect(found.map((c) => c.sharedWords)).toEqual([2]);
  });
});

/** Templates "common u<i> w<i % 400>", all sharing the word "common". */
function buildTexts(templateCount: number): string[] {
  const texts: string[] = [];
  for (let i = 0; i < templateCount; i += 1) {
    texts.push("common u" + String(i) + " w" + String(i % 400));
  }
  return texts;
}

function buildIndex(templateCount: number) {
  return buildTemplateWordIndex(counts(buildTexts(templateCount)));
}

function sentenceOf(wordCount: number): string[] {
  const words = ["common"];
  for (let i = 0; i < wordCount - 1; i += 1) words.push("w" + String(i % 400));
  return words;
}

describe("the index stays linear on a large scope", () => {
  // Local times: build 6 to 24 ms at 5,000 to 20,000 templates, lookup 0.1 to
  // 1 ms. Limits and floors are at least 20 times that. Probes are small so a
  // quadratic mutant fails fast.
  it("builds 20,000 templates fast and about linearly", () => {
    expectLinearTime({
      prepare: (size) => {
        const map = counts(buildTexts(size));
        return () => buildTemplateWordIndex(map);
      },
      probe: { size: 10_000, limitMs: 250 },
      // Sizes 8 times apart: quadratic growth (64x) beats linear times slack (32x).
      sizes: [2500, 5000, 20000],
      smallLimitMs: 150,
      largeLimitMs: 700,
      slack: 4,
      floorMs: 700,
    });
  });

  it("builds a correct index at 20,000 templates", () => {
    const index = buildIndex(20000);
    expect(index.templates).toHaveLength(20000);
    expect(index.postings.get("common")).toHaveLength(20000);
  });

  it("lookup time grows about linearly with the template count", () => {
    const sentence = sentenceOf(250);
    expectLinearTime({
      prepare: (size) => {
        const index = buildIndex(size);
        return () => findTemplateCandidates(index, sentence, 3);
      },
      probe: { size: 5000, limitMs: 30 },
      sizes: [5000, 10000, 20000],
      smallLimitMs: 30,
      largeLimitMs: 40,
      slack: 4,
      floorMs: 15,
    });
  });

  it("lookup time grows about linearly with the sentence length", () => {
    const index = buildIndex(20000);
    expectLinearTime({
      prepare: (size) => {
        const sentence = sentenceOf(size);
        return () => findTemplateCandidates(index, sentence, 3);
      },
      probe: { size: 250, limitMs: 30 },
      sizes: [125, 250, 500],
      smallLimitMs: 30,
      // Good code takes about 0.3 ms here; a scan over every template per
      // sentence word takes about 15 ms at 500 words, so the growth check
      // alone can't see it (linear in both sizes) and this limit does.
      largeLimitMs: 10,
      slack: 4,
      floorMs: 15,
    });
  });

  it("lookup is fast when the sentence repeats the most common word", () => {
    const index = buildIndex(20000);
    const sentence = Array.from({ length: 500 }, () => "common");
    const found = findTemplateCandidates(index, sentence, 600);
    expect(found).toHaveLength(MAX_TEMPLATE_CANDIDATES);
    expect(found.every((c) => c.sharedWords === 1)).toBe(true);
    const time = bestTime(() => findTemplateCandidates(index, sentence, 600));
    expect(time).toBeLessThan(40);
  });

  it("lookup stays fast when every template is a candidate", () => {
    const index = buildIndex(20000);
    const sentence = sentenceOf(250);
    const found = findTemplateCandidates(index, sentence, 1000);
    expect(found).toHaveLength(50);
    const time = bestTime(() => findTemplateCandidates(index, sentence, 1000));
    expect(time).toBeLessThan(60);
  });
});
