import { describe, expect, it } from "vitest";
import { expectLinearTime } from "@tulis/testkit";
import type { VariantGroup } from "../config/variants-types.js";
import { prepareDoc, type PreparedDoc } from "../prepare/prepare-doc.js";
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

function prepared(text: string): PreparedDoc {
  const doc = prepareDoc(text, "markdown");
  if (doc.kind !== "prepared") {
    throw new Error("expected a prepared doc");
  }
  return doc;
}

const terms = createTemplateTerms([signIn]);

describe("linear time", () => {
  // Guard only: prepareDoc dominates the cost, so a quadratic step across
  // sentences stays hidden at sizes under a second. The cap test carries the proof.
  it("handles many short sentences with a match and two capitalised words", () => {
    // Prepared outside the timer; only buildTemplates is timed.
    const unit = "Please log in to Alpha or Beta now.\n\n";
    expectLinearTime({
      prepare: (count) => {
        const doc = prepared(unit.repeat(count));
        return () => buildTemplates(doc, terms);
      },
      probe: { size: 500, limitMs: 300 },
      sizes: [1000, 2000, 4000],
      smallLimitMs: 400,
      largeLimitMs: 800,
      slack: 3,
      floorMs: 50,
    });
  });

  it("handles one paragraph near the length limit full of capitalised words", () => {
    const text = "Aa ".repeat(160).trim() + ".\n";
    const doc = prepared(text);
    expect(buildTemplates(doc, terms)).toHaveLength(1);
    expectLinearTime({
      prepare: (copies) => {
        const many = prepared(
          (
            ("Aa ".repeat(160) + "log in.").slice(0, MAX_TEMPLATE_LENGTH) +
            "\n\n"
          ).repeat(copies),
        );
        return () => buildTemplates(many, terms);
      },
      probe: { size: 100, limitMs: 300 },
      sizes: [200, 400, 800],
      smallLimitMs: 400,
      largeLimitMs: 800,
      slack: 3,
      floorMs: 50,
    });
  });
});

describe("MAX_TEMPLATES_PER_DOC", () => {
  // Preparing 10,001 sentences takes about half a second here and longer on slow CI.
  it("stops at the cap", { timeout: 30_000 }, () => {
    const doc = prepared("Sentence with enough words.\n\n".repeat(10_001));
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
    const doc = prepared(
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
