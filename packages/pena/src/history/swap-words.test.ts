import { describe, expect, it } from "vitest";
import {
  areWordForms,
  isEdgeWord,
  isSwapSide,
  onlySmallWords,
  swapSpelling,
} from "./swap-words.js";

describe("swapSpelling", () => {
  it("lower-cases, joins white space and trims", () => {
    expect(swapSpelling("  Log \n In ")).toBe("log in");
  });

  it("turns a right quote into an apostrophe and drops soft hyphens", () => {
    const quote = String.fromCodePoint(0x2019);
    const soft = String.fromCodePoint(0xad);
    const hyphen = String.fromCodePoint(0x2011);
    expect(swapSpelling(`don${quote}t co${soft}py e${hyphen}mail`)).toBe(
      "don't copy e-mail",
    );
  });
});

describe("isSwapSide", () => {
  it("takes one to three words of letters, hyphens and apostrophes", () => {
    expect(isSwapSide("click")).toBe(true);
    expect(isSwapSide("e-mail it now")).toBe(true);
    expect(isSwapSide("a b c d")).toBe(false);
    expect(isSwapSide("")).toBe(false);
    expect(isSwapSide("v2")).toBe(false);
    expect(isSwapSide("-")).toBe(false);
  });
});

describe("small words and word forms", () => {
  it("knows small words, alone and in a side", () => {
    expect(isEdgeWord("the")).toBe(true);
    expect(onlySmallWords("a the")).toBe(true);
    expect(onlySmallWords("to click")).toBe(false);
  });

  it("knows forms of one word", () => {
    expect(areWordForms("click", "clicks")).toBe(true);
    expect(areWordForms("click", "select")).toBe(false);
    expect(areWordForms("log in", "login")).toBe(false);
  });
});
