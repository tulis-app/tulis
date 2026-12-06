import { describe, expect, it } from "vitest";
import { templateWordKey, templateWords } from "./template-words.js";

describe("templateWordKey", () => {
  it.each([
    ["To", "to"],
    ["begin,", "begin"],
    ["portal.", "portal"],
    ["{PRODUCT}.", "{PRODUCT}"],
    ["(see", "see"],
    ["don't", "don't"],
    ["v1.2", "v1.2"],
    ["-", ""],
    ["", ""],
  ])("%s gives %s", (word, key) => {
    expect(templateWordKey(word)).toBe(key);
  });

  it("lower-cases a letter outside ASCII", () => {
    const upper = String.fromCodePoint(0xdc) + "ber";
    const lower = String.fromCodePoint(0xfc) + "ber";
    expect(templateWordKey(upper)).toBe(lower);
  });

  it("keeps a whole placeholder as written, whatever is glued to it", () => {
    expect(templateWordKey("({SIGN_IN}),")).toBe("{SIGN_IN}");
    expect(templateWordKey('"{CODE}":')).toBe("{CODE}");
    expect(templateWordKey("{SHORTCODE}")).toBe("{SHORTCODE}");
    expect(templateWordKey("{UI}!")).toBe("{UI}");
  });

  it("lower-cases a word that is not a whole placeholder", () => {
    expect(templateWordKey("{product}")).toBe("{product}");
    expect(templateWordKey("{Product}")).toBe("{product}");
    expect(templateWordKey("a{B}")).toBe("a{b}");
  });

  it("keeps digits and removes punctuation at both edges", () => {
    expect(templateWordKey("...42?!")).toBe("42");
    expect(templateWordKey("[Next]")).toBe("next");
  });
});

describe("templateWords", () => {
  it("splits the spec template into keys in order", () => {
    expect(
      templateWords("To begin, {SIGN_IN} to the {PRODUCT} portal."),
    ).toEqual(["to", "begin", "{SIGN_IN}", "to", "the", "{PRODUCT}", "portal"]);
  });

  it("handles placeholders glued to punctuation", () => {
    expect(templateWords("Open ({UI}), then {CODE}.")).toEqual([
      "open",
      "{UI}",
      "then",
      "{CODE}",
    ]);
  });

  it("splits on tabs, newlines and several spaces", () => {
    expect(templateWords("a\tb\n\nc   d \r\n e")).toEqual([
      "a",
      "b",
      "c",
      "d",
      "e",
    ]);
  });

  it("drops words that are only punctuation", () => {
    expect(templateWords("Save - then close")).toEqual([
      "save",
      "then",
      "close",
    ]);
  });

  it("gives no words for empty or all-punctuation text", () => {
    expect(templateWords("")).toEqual([]);
    expect(templateWords("   ")).toEqual([]);
    expect(templateWords("- ... !?")).toEqual([]);
  });
});
