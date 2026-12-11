import { describe, expect, it } from "vitest";
import {
  candidateKind,
  FUNCTION_WORDS,
  isAccidentalSplit,
  isHyphenated,
  isParticleSpelling,
  PARTICLES,
} from "./split-filter.js";

describe("word lists", () => {
  it("holds the function words from the rules", () => {
    expect(FUNCTION_WORDS.size).toBe(51);
    for (const word of ["a", "to", "can", "not", "all", "i", "its"]) {
      expect(FUNCTION_WORDS.has(word)).toBe(true);
    }
    expect(FUNCTION_WORDS.has("up")).toBe(false);
  });

  it("holds the particles from the rules", () => {
    expect([...PARTICLES].sort()).toEqual([
      "around",
      "away",
      "back",
      "down",
      "in",
      "off",
      "on",
      "out",
      "over",
      "through",
      "up",
    ]);
  });
});

describe("isAccidentalSplit", () => {
  it("catches two words with a function word in either place", () => {
    expect(isAccidentalSplit("a way")).toBe(true);
    expect(isAccidentalSplit("can not")).toBe(true);
    expect(isAccidentalSplit("in to")).toBe(true);
    expect(isAccidentalSplit("to do")).toBe(true);
  });

  it("keeps two words with no function word", () => {
    expect(isAccidentalSplit("set up")).toBe(false);
    expect(isAccidentalSplit("file system")).toBe(false);
  });

  it("never judges a one-word spelling", () => {
    expect(isAccidentalSplit("to")).toBe(false);
    expect(isAccidentalSplit("to-do")).toBe(false);
    expect(isAccidentalSplit("away")).toBe(false);
  });
});

describe("isHyphenated", () => {
  it("needs a hyphen and no space", () => {
    expect(isHyphenated("set-up")).toBe(true);
    expect(isHyphenated("set up")).toBe(false);
    expect(isHyphenated("setup")).toBe(false);
    expect(isHyphenated("set -up")).toBe(false);
  });
});

describe("isParticleSpelling", () => {
  it("needs exactly two words ending in a particle", () => {
    expect(isParticleSpelling("set up")).toBe(true);
    expect(isParticleSpelling("log in")).toBe(true);
    expect(isParticleSpelling("file system")).toBe(false);
    expect(isParticleSpelling("up")).toBe(false);
    expect(isParticleSpelling("up set")).toBe(false);
    expect(isParticleSpelling("set up now")).toBe(false);
  });
});

describe("candidateKind", () => {
  it("is verb-noun for a particle spelling beside a one-word spelling", () => {
    expect(candidateKind(["set up", "setup"])).toBe("verb-noun");
    expect(candidateKind(["set up", "set-up", "setup"])).toBe("verb-noun");
  });

  it.each([
    [
      "when no spelling is two words ending in a particle",
      ["file system", "filesystem"],
    ],
    ["for a particle spelling with no one-word partner", ["set up", "se tup"]],
    ["when the one-word partner is missing", ["set up"]],
  ])("is spelling %s", (_name, spellings) => {
    expect(candidateKind(spellings)).toBe("spelling");
  });
});
