import { expectFasterThan } from "@tulis/testkit";
import { describe, expect, it } from "vitest";
import { templateHash } from "./count-templates.js";
import { findNearMatch } from "./near-match.js";
import { buildTemplateWordIndex } from "./template-index.js";
import type { NearMatchResult, TemplateCount } from "./template-types.js";

function run(
  texts: readonly string[],
  sentence: string,
  maxAddedWords = 1,
): NearMatchResult {
  const counts = new Map<string, TemplateCount>();
  for (const text of texts) {
    counts.set(templateHash(text), { text, uses: 9, docs: 9 });
  }
  return findNearMatch(
    buildTemplateWordIndex(counts),
    counts,
    sentence,
    new Map(),
    { maxAddedWords, minDocs: 5 },
  );
}

describe("words that match Object.prototype names", () => {
  for (const name of ["__proto__", "constructor", "hasOwnProperty"]) {
    it("matches a sentence with " + name, () => {
      const result = run(
        ["Use " + name + " here now."],
        "use " + name + " here",
      );
      expect(result).toMatchObject({
        kind: "near",
        match: { addedWords: 1, reordered: false },
      });
    });

    it("is exact for " + name, () => {
      expect(
        run(["Use " + name + " here."], "Use " + name + " here.").kind,
      ).toBe("exact");
    });
  }
});

describe("bounded work", () => {
  // Guard: 50 contained templates of about 100 words cost at most 50 banded
  // distances; a full-matrix mutant is still fast at this size, so this
  // test only catches a gross blow-up.
  it("answers fast with 50 long contained templates (guard)", () => {
    const base = Array.from({ length: 100 }, (_, i) => "w" + String(i));
    const texts = Array.from({ length: 50 }, (_, i) =>
      [...base, "x" + String(i)].join(" "),
    );
    const sentence = base.join(" ");
    expect(run(texts, sentence).kind).toBe("near");
    // Alone on a quiet Mac: about 6 ms.
    expectFasterThan(() => run(texts, sentence), 150, {
      label: "50 contained templates",
      runs: 3,
    });
  });

  it("handles a 500-character sentence of one repeated word (guard)", () => {
    const sentence = "a ".repeat(250).trim();
    const template = "a ".repeat(251).trim();
    expect(run([template], sentence)).toMatchObject({
      kind: "near",
      match: { addedWords: 1 },
    });
    // Alone on a quiet Mac: about 0.2 ms.
    expectFasterThan(() => run([template], sentence), 10, {
      label: "one repeated word",
      runs: 3,
    });
  });
});
