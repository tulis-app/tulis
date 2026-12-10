import { describe, expect, it } from "vitest";
import { preparedDoc } from "../test-support/prepared-doc.js";
import { MAX_SPELLING_LENGTH, type DocSpellings } from "./discovery-types.js";
import {
  countSpellings,
  countSpellingsUpTo,
  createSpellingTally,
  createSpellingTallyUpTo,
} from "./count-spellings.js";

function counts(text: string): Map<string, number> {
  const result = new Map<string, number>();
  for (const item of countSpellings(preparedDoc(text)).spellings) {
    result.set(item.spelling, item.uses);
  }
  return result;
}

function lineOf(text: string, spelling: string): number | undefined {
  return countSpellings(preparedDoc(text)).spellings.find(
    (item) => item.spelling === spelling,
  )?.line;
}

function spellingsOf(
  ...items: [string, number, number?, number?][]
): DocSpellings {
  return {
    spellings: items.map(([spelling, uses, line, column]) => ({
      spelling,
      uses,
      line: line ?? 1,
      column: column ?? 1,
    })),
    truncated: false,
  };
}

describe("countSpellings", () => {
  it("counts one-word and two-word spellings", () => {
    const result = counts(
      "Set up the backup. The setup is done. Use set-up here.",
    );
    for (const spelling of [
      "set up",
      "setup",
      "set-up",
      "set",
      "up",
      "backup",
      "the backup",
      "the setup",
    ]) {
      expect(result.get(spelling), spelling).toBe(1);
    }
  });

  it("reports the line of the first use", () => {
    const text = "Set up the backup.\n\nThe setup is done.\n\nUse set-up here.";
    expect(lineOf(text, "set up")).toBe(1);
    expect(lineOf(text, "setup")).toBe(3);
    expect(lineOf(text, "set-up")).toBe(5);
    expect(lineOf(text, "the backup")).toBe(1);
    expect(lineOf(text, "the setup")).toBe(3);
  });

  it("reports the first word's line for a pair across a line break", () => {
    expect(lineOf("Alpha\nbeta gamma\n", "alpha beta")).toBe(1);
    expect(lineOf("Alpha\nbeta gamma\n", "beta gamma")).toBe(2);
  });

  it("reports the column of the first use", () => {
    const doc = preparedDoc("Alpha beta.\n\nGamma alpha beta.\n");
    const found = new Map(
      countSpellings(doc).spellings.map((item) => [item.spelling, item]),
    );
    expect(found.get("alpha")).toMatchObject({ line: 1, column: 1 });
    expect(found.get("beta")).toMatchObject({ line: 1, column: 7 });
    expect(found.get("alpha beta")).toMatchObject({ line: 1, column: 1 });
    expect(found.get("gamma")).toMatchObject({ line: 3, column: 1 });
    expect(found.get("gamma alpha")).toMatchObject({ line: 3, column: 1 });
  });

  it("merges upper and lower case and adds up uses", () => {
    const result = counts("Setup the Setup. SETUP again. setup.");
    expect(result.get("setup")).toBe(4);
  });

  it("merges decomposed and composed letters", () => {
    const decomposed = "cafe" + String.fromCodePoint(0x301);
    const composed = "caf" + String.fromCodePoint(0xe9);
    const result = counts(`${decomposed} and ${composed}`);
    expect(result.get(composed)).toBe(2);
    expect(result.has(decomposed)).toBe(false);
  });

  it("makes no pair across link markup", () => {
    const result = counts("Please [set](https://example.com/x) up now.");
    expect(result.get("set")).toBe(1);
    expect(result.get("up")).toBe(1);
    expect(result.has("set up")).toBe(false);
  });

  it("makes no pair across inline code", () => {
    const result = counts("Please set `x` up now.");
    expect(result.has("set up")).toBe(false);
    expect(result.has("set x")).toBe(false);
    expect(result.get("set")).toBe(1);
  });

  it("makes no pair across punctuation", () => {
    const result = counts("First set, up second.");
    expect(result.has("set up")).toBe(false);
    expect(result.has("set,")).toBe(false);
    expect(result.get("set")).toBe(1);
  });

  it("makes no pair when two words touch with nothing between them", () => {
    // The tokenizer never splits a word without a visible gap, so touch two
    // tokens by hand to reach the empty gap rule.
    const doc = preparedDoc("ab cd");
    const [first, second] = doc.blocks.flatMap((block) =>
      block.sentences.flatMap((sentence) => sentence.tokens),
    );
    if (first === undefined || second === undefined) {
      throw new Error("expected two tokens");
    }
    const touching = {
      ...second,
      source: { start: first.source.end, end: second.source.end },
    };
    const touched = {
      ...doc,
      blocks: doc.blocks.map((block) => ({
        ...block,
        sentences: block.sentences.map((sentence) => ({
          ...sentence,
          tokens: [first, touching],
        })),
      })),
    };
    const names = countSpellings(touched).spellings.map(
      (item) => item.spelling,
    );
    expect(names).toEqual(["ab", "cd"]);
  });

  it("makes a pair across a line break inside one paragraph", () => {
    expect(counts("Please set\nup the box.").get("set up")).toBe(1);
  });

  it("does not count underscore words, numbers or placeholders", () => {
    const result = counts("Use snake_case in 2026 with `code` now.");
    expect(result.has("snake_case")).toBe(false);
    expect(result.has("2026")).toBe(false);
    expect(result.has("code")).toBe(false);
    expect(result.has("in 2026")).toBe(false);
    expect(result.has("use snake_case")).toBe(false);
    expect(result.get("use")).toBe(1);
    expect(result.get("in")).toBe(1);
  });

  it("counts a word with digits and letters", () => {
    const result = counts("Try v2 today.");
    expect(result.get("v2")).toBe(1);
    expect(result.get("try v2")).toBe(1);
  });

  it("counts a 100 unit word but not a 101 unit one", () => {
    const hundred = "a".repeat(MAX_SPELLING_LENGTH);
    const tooLong = "a".repeat(MAX_SPELLING_LENGTH + 1);
    const result = counts(`${hundred} ${tooLong}`);
    expect(result.get(hundred)).toBe(1);
    expect(result.has(tooLong)).toBe(false);
    expect(result.has(`${hundred} ${tooLong}`)).toBe(false);
  });

  it("drops a pair longer than 100 units", () => {
    const fifty = "b".repeat(50);
    const result = counts(`${fifty} ${fifty} ${fifty.slice(1)}`);
    expect(result.has(`${fifty} ${fifty}`)).toBe(false);
    expect(result.get(`${fifty} ${fifty.slice(1)}`)).toBe(1);
  });

  it("counts headings and table cells", () => {
    const text = "# Heading words\n\n| Col one |\n| --- |\n| Cell two |\n";
    const result = counts(text);
    expect(result.get("heading words")).toBe(1);
    expect(result.get("col")).toBe(1);
    expect(result.get("cell two")).toBe(1);
  });

  it("does not count the frontmatter title", () => {
    const result = counts("---\ntitle: Zebra crossing\n---\n\nPlain body.\n");
    expect(result.has("zebra")).toBe(false);
    expect(result.has("zebra crossing")).toBe(false);
    expect(result.get("plain body")).toBe(1);
  });

  it("does not count an ignored passage", () => {
    const text =
      "Before.\n\n<!-- tulis-ignore-start -->\n\nHidden words.\n\n<!-- tulis-ignore-end -->\n\nAfter.\n";
    const result = counts(text);
    expect(result.has("hidden")).toBe(false);
    expect(result.get("before")).toBe(1);
    expect(result.get("after")).toBe(1);
  });

  it("sorts in UTF-16 order", () => {
    const high = String.fromCodePoint(0xe9);
    const names = countSpellings(preparedDoc(`${high} zeta Beta alpha`))
      .spellings.map((item) => item.spelling)
      .filter((spelling) => !spelling.includes(" "));
    expect(names).toEqual(["alpha", "beta", "zeta", high]);
    const all = countSpellings(
      preparedDoc(`${high} zeta Beta alpha`),
    ).spellings;
    const sorted = all
      .map((item) => item.spelling)
      .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
    expect(all.map((item) => item.spelling)).toEqual(sorted);
  });

  it("keeps the first spellings met when over the cap", () => {
    const doc = preparedDoc("one two three four one two");
    const result = countSpellingsUpTo(doc, 3);
    expect(result.truncated).toBe(true);
    expect(result.spellings).toEqual([
      { spelling: "one", uses: 2, line: 1, column: 1 },
      { spelling: "one two", uses: 2, line: 1, column: 1 },
      { spelling: "two", uses: 2, line: 1, column: 5 },
    ]);
  });

  it("is not truncated at exactly the cap", () => {
    const result = countSpellingsUpTo(preparedDoc("one two"), 3);
    expect(result.truncated).toBe(false);
    expect(result.spellings).toHaveLength(3);
  });
});

describe("createSpellingTally", () => {
  it("adds up uses and counts each doc once", () => {
    const tally = createSpellingTally("docs");
    tally.add(
      { path: "a/one.md", blobId: "b1" },
      spellingsOf(["setup", 3], ["only-a", 1]),
    );
    tally.add({ path: "b/two.md", blobId: "b2" }, spellingsOf(["setup", 2]));
    const result = tally.finish();
    expect(result.repo).toBe("docs");
    expect(result.docsCounted).toBe(2);
    expect(result.truncated).toBe(false);
    expect(result.spellings.get("setup")).toMatchObject({ uses: 5, docs: 2 });
    expect(result.spellings.get("only-a")).toMatchObject({ uses: 1, docs: 1 });
  });

  it("keeps one example per folder, in the order docs were added", () => {
    const tally = createSpellingTally("docs");
    tally.add(
      { path: "a/one.md", blobId: "b1" },
      spellingsOf(["setup", 1, 4, 7]),
    );
    tally.add({ path: "a/two.md", blobId: "b2" }, spellingsOf(["setup", 1, 5]));
    tally.add({ path: "b/x.md", blobId: "b3" }, spellingsOf(["setup", 1, 6]));
    const entry = tally.finish().spellings.get("setup");
    expect(entry?.examples).toEqual([
      { path: "a/one.md", blobId: "b1", line: 4, column: 7 },
      { path: "b/x.md", blobId: "b3", line: 6, column: 1 },
    ]);
  });

  it("keeps at most three examples", () => {
    const tally = createSpellingTally("docs");
    for (const folder of ["a", "b", "c", "d", "e"]) {
      tally.add(
        { path: `${folder}/x.md`, blobId: folder },
        spellingsOf(["setup", 1]),
      );
    }
    const entry = tally.finish().spellings.get("setup");
    expect(entry?.examples.map((example) => example.path)).toEqual([
      "a/x.md",
      "b/x.md",
      "c/x.md",
    ]);
  });

  it("treats the repo root as a folder", () => {
    const tally = createSpellingTally("docs");
    tally.add({ path: "readme.md", blobId: "r1" }, spellingsOf(["setup", 1]));
    tally.add({ path: "other.md", blobId: "r2" }, spellingsOf(["setup", 1]));
    tally.add({ path: "a/x.md", blobId: "a1" }, spellingsOf(["setup", 1]));
    const entry = tally.finish().spellings.get("setup");
    expect(entry?.examples.map((example) => example.path)).toEqual([
      "readme.md",
      "a/x.md",
    ]);
  });

  it("splits folders at the last slash", () => {
    const tally = createSpellingTally("docs");
    tally.add({ path: "a/b/x.md", blobId: "1" }, spellingsOf(["setup", 1]));
    tally.add({ path: "a/c/y.md", blobId: "2" }, spellingsOf(["setup", 1]));
    tally.add({ path: "a/z.md", blobId: "3" }, spellingsOf(["setup", 1]));
    const entry = tally.finish().spellings.get("setup");
    expect(entry?.examples).toHaveLength(3);
  });

  it("carries truncated over from a doc", () => {
    const tally = createSpellingTally("docs");
    tally.add(
      { path: "a.md", blobId: "1" },
      { spellings: [], truncated: true },
    );
    expect(tally.finish().truncated).toBe(true);
  });

  it("stops adding new spellings at the repo cap", () => {
    const tally = createSpellingTallyUpTo("docs", 2);
    tally.add({ path: "a.md", blobId: "1" }, spellingsOf(["a", 1], ["b", 1]));
    tally.add({ path: "b.md", blobId: "2" }, spellingsOf(["a", 2], ["c", 1]));
    const result = tally.finish();
    expect(result.truncated).toBe(true);
    expect([...result.spellings.keys()]).toEqual(["a", "b"]);
    expect(result.spellings.get("a")).toMatchObject({ uses: 3, docs: 2 });
  });

  it("is not truncated at exactly the repo cap", () => {
    const tally = createSpellingTallyUpTo("docs", 2);
    tally.add({ path: "a.md", blobId: "1" }, spellingsOf(["a", 1], ["b", 1]));
    expect(tally.finish().truncated).toBe(false);
  });

  it("throws when used after finish", () => {
    const tally = createSpellingTally("docs");
    tally.finish();
    expect(() => {
      tally.add({ path: "a.md", blobId: "1" }, spellingsOf(["a", 1]));
    }).toThrow("The spelling tally is finished.");
    expect(() => tally.finish()).toThrow("The spelling tally is finished.");
  });
});
