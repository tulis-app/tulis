import { describe, expect, it, vi } from "vitest";
import type * as TagTokensModule from "./tag-tokens.js";
import { warmUpTagger } from "./warm-up-tagger.js";

const tagged = vi.hoisted(() => {
  const sentences: number[] = [];
  return sentences;
});

vi.mock("./tag-tokens.js", async (importOriginal) => {
  const original = await importOriginal<typeof TagTokensModule>();
  return {
    ...original,
    tagSentence: (...args: Parameters<typeof original.tagSentence>) => {
      tagged.push(args[0].length);
      return original.tagSentence(...args);
    },
  };
});

describe("warmUpTagger", () => {
  it("tags one sentence, once per process", () => {
    warmUpTagger();
    warmUpTagger();
    expect(tagged).toEqual([3]);
  });
});
