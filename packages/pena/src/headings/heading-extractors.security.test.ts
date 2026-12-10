import { describe, expect, it } from "vitest";
import { expectFasterThan } from "@tulis/testkit";
import { createExtractorRegistry } from "../extract/registry.js";
import { runExtractors } from "../extract/run-extractors.js";
import { prepareDoc } from "../prepare/prepare-doc.js";
import { createHeadingCaseExtractor } from "./heading-case-extractor.js";

describe("many headings", () => {
  // Preparing 10,010 headings takes a few hundred ms and is most of the wall
  // time under full-suite load, so only the extractor run is timed. Alone it
  // takes about 28 ms; the 1,000 ms limit is more than 20 times that, for a
  // busy machine or a slow CI runner. A guard, not a proof: a cheap quadratic
  // scan over 10,000 findings takes about 100 to 200 ms, which no limit with
  // this much headroom can catch, and the cap keeps the input from growing.
  it("hits the 10,000 cap without throwing, quickly", () => {
    const text = "## Install the agent\n".repeat(10_010);
    const doc = prepareDoc(text, "markdown");
    if (doc.kind !== "prepared") throw new Error("not prepared");
    const registry = createExtractorRegistry([createHeadingCaseExtractor()]);
    let result: ReturnType<typeof runExtractors> | undefined;
    expectFasterThan(
      () => {
        result = runExtractors(registry, doc);
      },
      1000,
      { label: "runExtractors on 10,010 headings" },
    );
    expect(result?.observations).toHaveLength(10_000);
    expect(result?.problems).toEqual([
      { extractorId: "heading.case", kind: "too-many", count: 10 },
    ]);
  });

  it("never puts heading text in a value or a problem", () => {
    const doc = prepareDoc("## Secret Phrase Here\n", "markdown");
    if (doc.kind !== "prepared") throw new Error("not prepared");
    const result = runExtractors(
      createExtractorRegistry([createHeadingCaseExtractor()]),
      doc,
    );
    expect(result.observations.map((o) => o.value)).toEqual(["title"]);
    expect(JSON.stringify(result.problems)).not.toContain("Secret");
  });
});
