import { describe, expect, it } from "vitest";
import { expectLinearTime } from "@tulis/testkit";
import type { VariantGroup } from "../config/variants-types.js";
import { preparedDoc } from "../test-support/prepared-doc.js";
import { buildTemplates, createTemplateTerms } from "./build-templates.js";
import {
  MAX_TEMPLATE_LENGTH,
  MAX_TEMPLATES_PER_DOC,
} from "./template-types.js";

const signIn: VariantGroup = {
  id: "sign-in",
  kind: "synonym",
  variants: ["sign in", "log in"],
  source: "team",
};

const terms = createTemplateTerms([signIn]);

describe("linear time", () => {
  // Guard only: prepareDoc dominates the cost, so a quadratic step across
  // sentences stays hidden at sizes under a second. The cap test carries the proof.
  it("handles many short sentences with a match and two capitalised words", () => {
    // Prepared outside the timer; only buildTemplates is timed.
    const unit = "Please log in to Alpha or Beta now.\n\n";
    expectLinearTime({
      prepare: (count) => {
        const doc = preparedDoc(unit.repeat(count));
        return () => buildTemplates(doc, terms);
      },
      // Alone on a quiet Mac: probe 7 ms, sizes 3 and 26 ms (55 ms on a busy
      // one). Limits and floor are at least 20 times that. A mutant that copies
      // every sentence of the doc for each sentence takes about 3,000 to 4,500 ms
      // at 8,000 and fails the growth check.
      probe: { size: 500, limitMs: 300 },
      sizes: [1000, 8000],
      smallLimitMs: 400,
      largeLimitMs: 1200,
      slack: 3,
      floorMs: 800,
    });
  });

  // Guard only: each sentence costs about 80 microseconds here, so even the
  // cheapest quadratic step across sentences (about 28 ns per pair) takes only
  // 18 ms more at 800 sentences and stays hidden.
  it("handles one paragraph near the length limit full of capitalised words", () => {
    const text = "Aa ".repeat(160).trim() + ".\n";
    const doc = preparedDoc(text);
    expect(buildTemplates(doc, terms)).toHaveLength(1);
    expectLinearTime({
      prepare: (copies) => {
        const many = preparedDoc(
          (
            ("Aa ".repeat(160) + "log in.").slice(0, MAX_TEMPLATE_LENGTH) +
            "\n\n"
          ).repeat(copies),
        );
        return () => buildTemplates(many, terms);
      },
      // Alone on a quiet Mac: probe 12 ms, sizes 10, 19 and 38 ms (65 ms on a
      // busy one). Limits and floor are at least 20 times that.
      probe: { size: 100, limitMs: 300 },
      sizes: [200, 400, 800],
      smallLimitMs: 500,
      largeLimitMs: 1400,
      slack: 3,
      floorMs: 1_000,
    });
  });
});

describe("MAX_TEMPLATES_PER_DOC", () => {
  it("stops at the cap", () => {
    const doc = preparedDoc("Sentence with enough words.\n\n".repeat(10_001));
    expect(buildTemplates(doc, terms)).toHaveLength(MAX_TEMPLATES_PER_DOC);
  });
});

describe("regex characters in variants", () => {
  it("are matched literally or not at all, and never throw", () => {
    const group: VariantGroup = {
      id: "odd",
      kind: "synonym",
      variants: ["a.b", "(x)", "*"],
      source: "team",
    };
    const odd = createTemplateTerms([group]);
    const doc = preparedDoc(
      "Use axb and a.b and (x) and x and * here today.\n\nPlain words stay put.\n",
    );
    let result: ReturnType<typeof buildTemplates> = [];
    expect(() => {
      result = buildTemplates(doc, odd);
    }).not.toThrow();
    // "axb" and "x" are not matches; "." and "*" are not patterns.
    expect(result[0]).toEqual([
      "Use axb and {ODD} and {ODD} and x and {ODD} here today.",
      1,
      [0, 3],
      0,
      47,
    ]);
    expect(result[1]?.[0]).toBe("Plain words stay put.");
  });
});
