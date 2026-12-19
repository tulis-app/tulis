import { expectLinearTime } from "@tulis/testkit";
import { describe, expect, it } from "vitest";
import { DEFAULT_CONFIG } from "../config/config-defaults.js";
import { prepareDoc, type PreparedDoc } from "../prepare/prepare-doc.js";
import { createTemplateTerms } from "../templates/build-templates.js";
import { templateHash } from "../templates/count-templates.js";
import type {
  TemplateCount,
  TemplateCounts,
} from "../templates/template-types.js";
import { findPageRewrites } from "./page-rewrites.js";

function counts(texts: readonly string[]): TemplateCounts {
  const repo = new Map<string, TemplateCount>();
  for (const text of texts) {
    repo.set(templateHash(text), { text, uses: 9, docs: 9 });
  }
  return { repo, docTypes: new Map() };
}

function docOf(text: string): PreparedDoc {
  const doc = prepareDoc(text, "markdown");
  if (doc.kind === "skipped") throw new Error("skipped");
  return doc;
}

function find(doc: PreparedDoc, templates: TemplateCounts) {
  return findPageRewrites({
    doc,
    terms: createTemplateTerms([]),
    index: { templates, properNounForms: new Map() },
    config: DEFAULT_CONFIG,
    ownTemplates: [],
    flags: [],
    confidence: {
      weights: DEFAULT_CONFIG.tuning.confidenceWeights,
      threshold: DEFAULT_CONFIG.threshold,
      minDocs: DEFAULT_CONFIG.minDocs,
      recency: { kind: "equal", reason: "no-history" },
      groups: [],
    },
  });
}

describe("findPageRewrites with hostile templates", () => {
  const doc = docOf("Run `a` then `b` to finish.\n");

  it("survives braces, long placeholder runs and empty names", () => {
    const hostile = counts([
      "{".repeat(400) + " then to finish run",
      "}{".repeat(200),
      "{CODE}".repeat(80),
      "to finish run {CODE} then {CODE}",
      "{__proto__} {CODE} then {CODE} to finish run",
    ]);
    expect(() => find(doc, hostile)).not.toThrow();
  });

  it("does not fill a value that holds a placeholder a second time", () => {
    const text = "Run `{PRODUCT}` to finish.\n";
    const result = find(docOf(text), counts(["To finish, run {CODE}."]));
    expect(result.map((r) => r.rewrite)).toEqual([
      "To finish, run `{PRODUCT}`.",
    ]);
  });

  it("finds nothing without templates or sentences", () => {
    expect(find(doc, counts([]))).toEqual([]);
    expect(find(docOf("# Title\n"), counts(["a b c d"]))).toEqual([]);
  });
});

describe("findPageRewrites cost", () => {
  // The word index and the candidate cap bound each lookup, so time should
  // grow with the sentences only. Prepared docs are built outside the timer.
  const templates = counts(
    Array.from(
      { length: 2000 },
      (_, i) => `alpha beta gamma delta epsilon t${String(i)}`,
    ),
  );
  it("grows linearly with the number of page sentences", () => {
    expectLinearTime({
      prepare: (size) => {
        const sentences = Array.from(
          { length: size },
          (_, i) => `Alpha beta gamma delta s${String(i)}.`,
        );
        const doc = docOf(sentences.join(" ") + "\n");
        return () => {
          find(doc, templates);
        };
      },
      probe: { size: 200, limitMs: 500 },
      sizes: [100, 200, 400],
      smallLimitMs: 400,
      largeLimitMs: 1200,
      slack: 3,
      floorMs: 1200,
    });
  });
});
