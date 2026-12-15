import { describe, expect, it } from "vitest";
import { createExtractorRegistry } from "../extract/registry.js";
import { runExtractors } from "../extract/run-extractors.js";
import { prepareDoc } from "../prepare/prepare-doc.js";
import { createCodeShellPromptExtractor } from "./code-shell-prompt-extractor.js";

describe("createCodeShellPromptExtractor", () => {
  it("has the id code.shell-prompt and document scope", () => {
    const extractor = createCodeShellPromptExtractor();
    expect(extractor.id).toBe("code.shell-prompt");
    expect(extractor.scope).toBe("document");
  });

  it("judges shell blocks only, and skips undecided ones", () => {
    const doc = prepareDoc(
      "```bash\n$ ls\n```\n\n```zsh\nls\n```\n\n```yaml\n$ a\n```\n\n```sh\n# c\n```\n\n```\n$ x\n```\n",
      "markdown",
    );
    if (doc.kind !== "prepared") throw new Error("not prepared");
    const result = runExtractors(
      createExtractorRegistry([createCodeShellPromptExtractor()]),
      doc,
    );
    expect(result.problems).toEqual([]);
    expect(result.observations.map((o) => o.dimension + "=" + o.value)).toEqual(
      ["code.shell-prompt=dollar", "code.shell-prompt=none"],
    );
  });

  it("records nothing for a shell block that mixes commands and output", () => {
    const doc = prepareDoc(
      "```shell\n$ dbt run\nRunning with dbt=1.7\n```\n\n```shell\n$ ls\n```\n",
      "markdown",
    );
    if (doc.kind !== "prepared") throw new Error("not prepared");
    const result = runExtractors(
      createExtractorRegistry([createCodeShellPromptExtractor()]),
      doc,
    );
    expect(result.problems).toEqual([]);
    expect(result.observations.map((o) => o.value)).toEqual(["dollar"]);
    expect(result.observations.map((o) => o.line)).toEqual([6]);
  });

  it("records nothing for a shell-tagged block that is a table of output", () => {
    const doc = prepareDoc(
      "```text\nx\n```\n\n```bash\nNAME   AGE\nweb   1m\n```\n",
      "markdown",
    );
    if (doc.kind !== "prepared") throw new Error("not prepared");
    const result = runExtractors(
      createExtractorRegistry([createCodeShellPromptExtractor()]),
      doc,
    );
    expect(result.observations).toEqual([]);
  });
});
