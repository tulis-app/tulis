import { afterEach, describe, expect, it } from "vitest";
import type { VariantGroup } from "../config/variants-types.js";
import { createBuiltInExtractors } from "../extract/built-in-extractors.js";
import { createExtractorRegistry } from "../extract/registry.js";
import { createProductNameMatcher } from "../markdown/product-names.js";
import type { MarkdownSyntax } from "../markdown/parse-markdown.js";
import { createTemplateTerms } from "../templates/build-templates.js";
import { analyseDoc } from "./analyse-doc.js";
import { createDocAnalyser, type DocAnalyser } from "./doc-analyser.js";

const groups: VariantGroup[] = [
  {
    id: "sign-in",
    kind: "synonym",
    variants: ["sign in", "log in"],
    source: "team",
  },
  {
    id: "setup",
    kind: "verb-noun",
    noun: "setup",
    verb: "set up",
    source: "team",
  },
];
const registry = createExtractorRegistry(createBuiltInExtractors({ groups }));
const templateTerms = createTemplateTerms(groups);

const open: DocAnalyser[] = [];

function newAnalyser(productNames?: readonly string[]): DocAnalyser {
  const analyser = createDocAnalyser(
    productNames === undefined ? { groups } : { groups, productNames },
  );
  open.push(analyser);
  return analyser;
}

afterEach(async () => {
  await Promise.all(open.splice(0).map((analyser) => analyser.close()));
});

interface Doc {
  readonly text: string;
  readonly syntax: MarkdownSyntax;
}

const docs: Doc[] = [
  {
    text: "# Working With Secrets\n\nPlease log in. Sign in now. Visit the Console.\n",
    syntax: "markdown",
  },
  { text: "# Title\n\nTo set up the tool, run it.\n", syntax: "mdx" },
  { text: "---\nlang: ja\n---\n\nText.\n", syntax: "markdown" },
  { text: "Text.\n\n<div>\n\nMore.\n", syntax: "mdx" },
];

describe("createDocAnalyser", () => {
  it("matches analyseDoc on the main thread, groups included", async () => {
    const analyser = newAnalyser();
    for (const doc of docs) {
      const result = await analyser.analyse(doc.text, doc.syntax);
      expect(result).toEqual(
        analyseDoc(doc.text, doc.syntax, { registry, templateTerms }),
      );
    }
    const first = await analyser.analyse(docs[0]?.text ?? "", "markdown");
    if (first.kind !== "analysed") throw new Error("not analysed");
    const dimensions = first.observations.map((o) => o.dimension);
    expect(dimensions).toContain("term.sign-in");
  });

  it("masks product names with a matcher built in the worker", async () => {
    const names = ["Acme Cloud"];
    const text = "# Title\n\nAcme Cloud is fast. It runs on Acme Cloud.\n";
    const result = await newAnalyser(names).analyse(text, "markdown");
    const options = {
      registry,
      templateTerms,
      productNames: createProductNameMatcher(names),
    };
    expect(result).toEqual(analyseDoc(text, "markdown", options));
    expect(result).not.toEqual(
      analyseDoc(text, "markdown", { registry, templateTerms }),
    );
  });

  it("returns docs in order, in a row and in parallel", async () => {
    const analyser = newAnalyser();
    const parallel = await Promise.all(
      docs.map((doc) => analyser.analyse(doc.text, doc.syntax)),
    );
    const expected = docs.map((doc) =>
      analyseDoc(doc.text, doc.syntax, { registry, templateTerms }),
    );
    expect(parallel).toEqual(expected);
    for (const [index, doc] of docs.entries()) {
      expect(await analyser.analyse(doc.text, doc.syntax)).toEqual(
        expected[index],
      );
    }
  });

  it("closes twice and rejects analyse after close", async () => {
    const analyser = newAnalyser();
    await analyser.analyse("Text.\n", "markdown");
    await analyser.close();
    await analyser.close();
    await expect(analyser.analyse("Text.\n", "markdown")).rejects.toThrow(
      /closed/,
    );
  });
});
