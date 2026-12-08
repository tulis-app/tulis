import { describe, expect, it } from "vitest";
import { createBuiltInExtractors } from "../extract/built-in-extractors.js";
import { createExtractorRegistry } from "../extract/registry.js";
import { createTemplateTerms } from "../templates/build-templates.js";
import { analyseDocWithWarnings } from "./analyse-doc.js";

const registry = createExtractorRegistry(
  createBuiltInExtractors({ groups: [] }),
);
const templateTerms = createTemplateTerms([]);

describe("analyseDocWithWarnings doc", () => {
  it("returns the preparation of an analysed page", () => {
    const result = analyseDocWithWarnings(
      "Some words in a sentence.\n",
      "markdown",
      {
        registry,
        templateTerms,
      },
    );
    expect(result.analysis.kind).toBe("analysed");
    expect(result.doc?.kind).toBe("prepared");
    expect(result.doc?.parsed.source).toBe("Some words in a sentence.\n");
  });

  it("is undefined for a skipped page", () => {
    const result = analyseDocWithWarnings("<div", "mdx", {
      registry,
      templateTerms,
    });
    expect(result.analysis.kind).toBe("skipped");
    expect(result.doc).toBeUndefined();
  });

  it("is not part of the stored analysis", () => {
    const result = analyseDocWithWarnings(
      "Some words in a sentence.\n",
      "markdown",
      {
        registry,
        templateTerms,
      },
    );
    expect(JSON.stringify(result.analysis)).not.toContain("parsed");
  });
});
