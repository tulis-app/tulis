import { describe, expect, it } from "vitest";
import { expectLinearTime } from "@tulis/testkit";
import type { VariantGroup } from "../config/variants-types.js";
import { MAX_OBSERVATIONS_PER_EXTRACTOR } from "../extract/observation.js";
import { createExtractorRegistry } from "../extract/registry.js";
import { runExtractors } from "../extract/run-extractors.js";
import { sentenceTags } from "../prepare/sentence-tags.js";
import { type PreparedDoc } from "../prepare/prepare-doc.js";
import { preparedDoc } from "../test-support/prepared-doc.js";
import { createVerbNounExtractor } from "./verb-noun-extractor.js";

const groups: readonly VariantGroup[] = [
  {
    id: "login-form",
    kind: "verb-noun",
    noun: "login",
    verb: "log in",
    source: "seed",
  },
  {
    id: "setup-form",
    kind: "verb-noun",
    noun: "setup",
    verb: "set up",
    source: "seed",
  },
];

function run(doc: PreparedDoc) {
  return runExtractors(
    createExtractorRegistry([createVerbNounExtractor(groups)]),
    doc,
  );
}

describe("timing", () => {
  // A guard against a slow matcher or role rules over a mid-size paragraph.
  // It cannot catch a quadratic lookup per match (about 1,600 matches here is
  // too few); the extraction-only test below does.
  it("stays linear for a long paragraph of matches", () => {
    expectLinearTime({
      prepare: (size) => {
        const doc = preparedDoc(
          "login to the portal setup the cluster ".repeat(size) + "\n",
        );
        return () => run(doc);
      },
      // Alone on a Mac: 2.0, 2.7, 4.6 and 8.9 ms at 100, 200, 400 and 800. The
      // floor (180 ms) is 20 times the largest, for a slow CI runner.
      probe: { size: 100, limitMs: 200 },
      sizes: [200, 400, 800],
      smallLimitMs: 300,
      largeLimitMs: 600,
      slack: 4,
      floorMs: 180,
    });
  });

  // Tagging is cached before the timer starts, so only extract() is timed.
  // Every token is a match, so a per-match scan over the tokens is quadratic.
  // Alone on a Mac (best of three, with other work running) good code takes
  // about 10, 30, 45 and 100 ms at 5,000, 10,000, 20,000 and 60,000 matches, so
  // each limit and the floor are at least 20 times that, for slow CI. A
  // findIndex for only the first lookup, the cheapest mutant, takes 2 to 5 s at
  // the 20,000 probe and about 9 s at 60,000, so it fails by more than 2 times.
  it("extraction alone stays linear with a match on every token", () => {
    const extractor = createVerbNounExtractor(groups);
    expectLinearTime({
      prepare: (size) => {
        const doc = preparedDoc("login ".repeat(size) + "\n");
        const units = doc.blocks.flatMap((block) =>
          block.sentences.map((sentence) => {
            sentenceTags(sentence);
            return { block, sentence };
          }),
        );
        return () => {
          for (const { block, sentence } of units) {
            extractor.extract(sentence, { doc, block });
          }
        };
      },
      probe: { size: 20000, limitMs: 1000 },
      sizes: [5000, 20000, 60000],
      smallLimitMs: 300,
      largeLimitMs: 2000,
      slack: 4,
      floorMs: 2000,
    });
  });

  // Correctness at 256 KiB, with no time bound: the timing is covered above.
  it("handles a 256 KiB paragraph, the runner capping the findings", () => {
    const text = "login to the portal setup the cluster ".repeat(6900);
    expect(text.length).toBeGreaterThan(256 * 1024);
    const result = run(preparedDoc(text + "\n"));
    // 6,900 repeats give 13,800 findings; the runner keeps the first 10,000.
    expect(result.problems).toEqual([
      {
        extractorId: "term.verb-noun",
        kind: "too-many",
        count: 13800 - MAX_OBSERVATIONS_PER_EXTRACTOR,
      },
    ]);
    expect(result.observations).toHaveLength(MAX_OBSERVATIONS_PER_EXTRACTOR);
  });
});

describe("edges", () => {
  it("handles a match at the very start and end of a sentence", () => {
    for (const text of [
      "login",
      "log in",
      "Setup",
      "set up",
      "login. setup",
      "log-in",
    ]) {
      const result = run(preparedDoc(text + "\n"));
      expect(result.problems).toEqual([]);
    }
  });

  it("never throws, and carries no doc text if it did", () => {
    // The runner catches a throwing extractor and keeps only its id, so a
    // throw shows as a "threw" problem, never as a thrown error.
    const result = run(preparedDoc("SECRET-PHRASE login\n"));
    expect(result.problems).toEqual([]);
    expect(JSON.stringify(result.problems)).not.toContain("SECRET");
  });
});
