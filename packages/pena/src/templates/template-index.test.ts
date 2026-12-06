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

/** A counts map from [hash, text] pairs, in the order given. */
function counts(
  rows: readonly (readonly [string, string])[],
): ReadonlyMap<string, TemplateCount> {
  return new Map(
    rows.map(([hash, text]) => [hash, { text, uses: 2, docs: 2 }] as const),
  );
}

function find(
  rows: readonly (readonly [string, string])[],
  sentence: string,
  maxEdits: number,
): string[] {
  const index = buildTemplateWordIndex(counts(rows));
  return findTemplateCandidates(index, templateWords(sentence), maxEdits).map(
    (candidate) => candidate.hash,
  );
}

describe("buildTemplateWordIndex", () => {
  it("indexes templates in map order with their words", () => {
    const index = buildTemplateWordIndex(
      counts([
        ["b", "Open the app."],
        ["a", "Close it."],
      ]),
    );
    expect(index.templates).toEqual([
      { hash: "b", text: "Open the app.", words: ["open", "the", "app"] },
      { hash: "a", text: "Close it.", words: ["close", "it"] },
    ]);
  });

  it("lists postings in ascending position with repeat counts", () => {
    const index = buildTemplateWordIndex(
      counts([
        ["h1", "the cat"],
        ["h2", "the dog and the cat"],
        ["h3", "a bird"],
      ]),
    );
    expect(index.postings.get("the")).toEqual([
      { template: 0, count: 1 },
      { template: 1, count: 2 },
    ]);
    expect(index.postings.get("cat")).toEqual([
      { template: 0, count: 1 },
      { template: 1, count: 1 },
    ]);
    expect(index.postings.get("bird")).toEqual([{ template: 2, count: 1 }]);
    expect(index.postings.has("missing")).toBe(false);
  });

  it("keeps a punctuation-only template in templates but in no posting", () => {
    const index = buildTemplateWordIndex(
      counts([
        ["h1", "- ..."],
        ["h2", "go"],
      ]),
    );
    expect(index.templates).toHaveLength(2);
    expect(index.templates[0]?.words).toEqual([]);
    expect(index.postings.get("go")).toEqual([{ template: 1, count: 1 }]);
    expect(index.postings.size).toBe(1);
  });

  it("builds an empty index from no templates", () => {
    const index = buildTemplateWordIndex(new Map());
    expect(index.templates).toEqual([]);
    expect(index.postings.size).toBe(0);
  });
});

describe("findTemplateCandidates", () => {
  const rows = [
    ["h1", "To begin, {SIGN_IN} to the {PRODUCT} portal."],
  ] as const;

  it("returns an exact match with its shared count and words", () => {
    const index = buildTemplateWordIndex(counts(rows));
    const found = findTemplateCandidates(
      index,
      templateWords("To begin, {SIGN_IN} to the {PRODUCT} portal."),
      0,
    );
    expect(found).toEqual([
      {
        hash: "h1",
        text: "To begin, {SIGN_IN} to the {PRODUCT} portal.",
        words: ["to", "begin", "{SIGN_IN}", "to", "the", "{PRODUCT}", "portal"],
        sharedWords: 7,
      },
    ]);
  });

  it("finds the reordered spec sentence at maxEdits 0", () => {
    expect(find(rows, "{SIGN_IN} to the {PRODUCT} portal to begin", 0)).toEqual(
      ["h1"],
    );
  });

  it("ignores case and edge punctuation", () => {
    expect(find([["h", "To begin,"]], "to begin", 0)).toEqual(["h"]);
  });

  it("returns a changed word at maxEdits 1 but not 0", () => {
    const one = [["h", "open the red door now"]] as const;
    expect(find(one, "open the blue door now", 1)).toEqual(["h"]);
    expect(find(one, "open the blue door now", 0)).toEqual([]);
  });

  it("returns an added word at maxEdits 1 but not 0", () => {
    const one = [["h", "open the door"]] as const;
    expect(find(one, "open the big door", 1)).toEqual(["h"]);
    expect(find(one, "open the big door", 0)).toEqual([]);
  });

  it("returns a removed word at maxEdits 1 but not 0", () => {
    const one = [["h", "open the big door"]] as const;
    expect(find(one, "open the door", 1)).toEqual(["h"]);
    expect(find(one, "open the door", 0)).toEqual([]);
  });

  it("drops a template whose length differs by more than maxEdits", () => {
    const one = [["h", "open the door"]] as const;
    expect(find(one, "open the door now please", 1)).toEqual([]);
    expect(find(one, "open the door now please", 2)).toEqual(["h"]);
  });

  it("drops a template that shares too few words", () => {
    const one = [["h", "a b c d"]] as const;
    expect(find(one, "a x y z", 2)).toEqual([]);
    expect(find(one, "a x y z", 3)).toEqual(["h"]);
  });

  it("never returns a template that shares no words", () => {
    const one = [["h", "alpha beta"]] as const;
    expect(find(one, "gamma delta", 1000)).toEqual([]);
    expect(find(one, "gamma delta", Number.MAX_SAFE_INTEGER)).toEqual([]);
  });

  it("counts repeated words with the smaller count", () => {
    const index = buildTemplateWordIndex(counts([["h", "the"]]));
    const found = findTemplateCandidates(index, ["the", "the", "the"], 2);
    expect(found.map((candidate) => candidate.sharedWords)).toEqual([1]);
    expect(findTemplateCandidates(index, ["the", "the", "the"], 1)).toEqual([]);
  });

  it("counts a repeated template word against the sentence count", () => {
    const index = buildTemplateWordIndex(counts([["h", "the the the"]]));
    const found = findTemplateCandidates(index, ["the"], 2);
    expect(found.map((candidate) => candidate.sharedWords)).toEqual([1]);
  });

  it("orders by shared words, then length difference, then hash", () => {
    const rows2 = [
      ["a", "x y z w"],
      ["b", "x y z"],
      ["c", "x y z"],
      ["d", "x y z q"],
      ["e", "x y q"],
      ["f", "x y z w v"],
    ] as const;
    // sentence "x y z": shared 3 for a, b, c, d, f; 2 for e.
    // length gap: b, c = 0; a, d = 1; f = 2.
    expect(find(rows2, "x y z", 5)).toEqual(["b", "c", "a", "d", "f", "e"]);
  });

  it("returns the first 50 in order when more match", () => {
    const many: [string, string][] = [];
    for (let i = 0; i < 80; i += 1) {
      many.push(["h" + String(1000 + i), "common word"]);
    }
    many.push(["z-best", "common word extra"]);
    const found = find(many, "common word", 1);
    expect(found).toHaveLength(MAX_TEMPLATE_CANDIDATES);
    expect(found).toEqual(
      many
        .slice(0, 50)
        .map(([hash]) => hash)
        .sort(),
    );
  });

  it("returns nothing for no words", () => {
    expect(find(rows, "", 5)).toEqual([]);
  });

  it("returns nothing for an empty index", () => {
    const index = buildTemplateWordIndex(new Map());
    expect(findTemplateCandidates(index, ["a"], 1)).toEqual([]);
  });

  it.each([-1, 1.5, Number.NaN, Number.POSITIVE_INFINITY])(
    "throws a RangeError for maxEdits %s",
    (maxEdits) => {
      const index = buildTemplateWordIndex(counts(rows));
      expect(() => findTemplateCandidates(index, ["to"], maxEdits)).toThrow(
        RangeError,
      );
      expect(() => findTemplateCandidates(index, [], maxEdits)).toThrow(
        RangeError,
      );
    },
  );
});
