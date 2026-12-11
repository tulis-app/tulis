import { expectLinearTime } from "@tulis/testkit";
import { describe, expect, it } from "vitest";
import { preparedDoc } from "../test-support/prepared-doc.js";
import { countSpellings } from "./count-spellings.js";
import { MAX_SPELLINGS_PER_DOC } from "./discovery-types.js";

/** Distinct made-up words: "wa", "wb", ... in base 26. */
function madeUpWords(count: number): string[] {
  const words: string[] = [];
  for (let i = 0; i < count; i += 1) {
    let rest = i;
    let word = "w";
    do {
      word += String.fromCharCode(97 + (rest % 26));
      rest = Math.floor(rest / 26);
    } while (rest > 0);
    words.push(word);
  }
  return words;
}

describe("countSpellings limits", () => {
  it("caps a paragraph of 30,000 distinct words", () => {
    const doc = preparedDoc(madeUpWords(30_000).join(" ") + "\n");
    const result = countSpellings(doc);
    expect(result.spellings.length).toBeLessThanOrEqual(MAX_SPELLINGS_PER_DOC);
    expect(result.truncated).toBe(true);
  });
});

describe("countSpellings is linear", () => {
  it("many distinct words in one paragraph", () => {
    expectLinearTime({
      prepare: (size) => {
        const doc = preparedDoc(madeUpWords(size).join(" ") + "\n");
        const run = () => countSpellings({ ...doc });
        run();
        return run;
      },
      probe: { size: 5000, limitMs: 100 },
      sizes: [1000, 2000, 8000],
      smallLimitMs: 100,
      largeLimitMs: 150,
      slack: 4,
      // Alone on a quiet Mac: about 6 ms at 8000. The floor is 25 times that.
      floorMs: 150,
    });
  });
});

describe("countSpellings and odd characters", () => {
  it("counts words that hold bidi and zero-width characters", () => {
    const bidi = String.fromCodePoint(0x202e);
    const zeroWidth = String.fromCodePoint(0x200b);
    const joiner = String.fromCodePoint(0x200d);
    const text = `set${bidi}up and set${zeroWidth}up and se${joiner}t up.`;
    const result = countSpellings(preparedDoc(text));
    expect(result.truncated).toBe(false);
    const names = result.spellings.map((item) => item.spelling);
    expect(names).toContain("and");
    expect(names).toContain("up");
    for (const item of result.spellings) {
      expect(item.uses).toBeGreaterThan(0);
      expect(item.line).toBe(1);
    }
  });
});
