import { describe, expect, it } from "vitest";
import { createExtractorRegistry } from "../extract/registry.js";
import { runExtractors } from "../extract/run-extractors.js";
import { prepareDoc } from "../prepare/prepare-doc.js";
import { createCodeLangTagExtractor } from "./code-lang-tag-extractor.js";

describe("createCodeLangTagExtractor", () => {
  it("has the id code.lang-tag and document scope", () => {
    const extractor = createCodeLangTagExtractor();
    expect(extractor.id).toBe("code.lang-tag");
    expect(extractor.scope).toBe("document");
  });

  it("records present and missing for fenced blocks, nothing for indented", () => {
    const doc = prepareDoc(
      "```js\nx\n```\n\n```\ny\n```\n\nText\n\n    old\n\n~~~\nz\n~~~\n",
      "markdown",
    );
    if (doc.kind !== "prepared") throw new Error("not prepared");
    const result = runExtractors(
      createExtractorRegistry([createCodeLangTagExtractor()]),
      doc,
    );
    expect(result.problems).toEqual([]);
    expect(result.observations.map((o) => o.dimension + "=" + o.value)).toEqual(
      [
        "code.lang-tag=present",
        "code.lang-tag=missing",
        "code.lang-tag=missing",
      ],
    );
  });

  it("records nothing for a block that looks like command output", () => {
    const doc = prepareDoc(
      "```shell\nkubectl get pods\n```\n\nThe output is similar to:\n\n```\nNAME   READY\nweb   1/1\n```\n\n```\nplain\n```\n",
      "markdown",
    );
    if (doc.kind !== "prepared") throw new Error("not prepared");
    const result = runExtractors(
      createExtractorRegistry([createCodeLangTagExtractor()]),
      doc,
    );
    expect(result.problems).toEqual([]);
    expect(result.observations.map((o) => o.value)).toEqual([
      "present",
      "missing",
    ]);
    expect(result.observations.map((o) => o.line)).toEqual([1, 12]);
  });
});

describe("createCodeLangTagExtractor on blocks with no language", () => {
  function findings(text: string): string[] {
    const doc = prepareDoc(text, "markdown");
    if (doc.kind !== "prepared") throw new Error("not prepared");
    const result = runExtractors(
      createExtractorRegistry([createCodeLangTagExtractor()]),
      doc,
    );
    expect(result.problems).toEqual([]);
    return result.observations.map((o) => `${String(o.line)}=${o.value}`);
  }

  it("leaves out an untagged tree and counts an untagged command", () => {
    const text =
      "```\nproject/\n├── docs/\n└── README.md\n```\n\n```\nkubectl get pods\n```\n";
    expect(findings(text)).toEqual(["7=missing"]);
  });

  it("leaves out a tagged text tree", () => {
    const text = "```text\nproject/\n├── docs/\n└── README.md\n```\n";
    expect(findings(text)).toEqual([]);
  });

  it("leaves out output after an untagged command", () => {
    const text = "```\nkubectl get pods\n```\n\n```\nfoo: bar\n```\n";
    expect(findings(text)).toEqual(["1=missing"]);
  });
});
