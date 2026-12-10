import { expectLinearTime } from "@tulis/testkit";
import { describe, it } from "vitest";
import { prepareDoc, type PreparedDoc } from "../prepare/prepare-doc.js";
import { findHeadingSkip } from "./heading-skip.js";
import { findIntro } from "./intro.js";
import { createShapeSectionsExtractor } from "./shape-extractors.js";

function build(text: string): PreparedDoc {
  const result = prepareDoc(text, "markdown");
  if (result.kind !== "prepared") {
    throw new Error("expected a prepared doc");
  }
  return result;
}

// Alone on a Mac, every timing below takes 0.1 to 3 ms, except the opening-tag
// test (2.5 ms at 250, 61 ms at 7,000). The absolute limits
// are more than 20 times that, for a busy machine or a slow CI runner. The
// growth floor is 40 ms so a quiet small run cannot make the growth limit
// tighter than a busy large one.
const limits = { slack: 4, floorMs: 40, smallLimitMs: 60, largeLimitMs: 150 };

describe("doc shape checks are linear on hostile input", () => {
  // Alone this takes 2.5 ms at 250, 4 ms at 500 and 61 ms at 7,000. Without the
  // look-ahead bound it takes about 4 s at 7,000, so the growth check catches
  // it. The floor (1,200 ms) is 20 times the alone time at 7,000, for a busy
  // machine or a slow CI runner, and the mutant is still over 3 times that.
  it("opening tags with no closing tag (bounded look-ahead)", () => {
    expectLinearTime({
      prepare: (size) => {
        const doc = build("# T\n\n" + "{{< d >}}\n\n".repeat(size) + "Text.\n");
        return () => findIntro({ ...doc });
      },
      probe: { size: 500, limitMs: 200 },
      sizes: [250, 500, 7000],
      slack: 2,
      floorMs: 1200,
      smallLimitMs: 100,
      largeLimitMs: 2500,
    });
  });

  it("many note boxes before the first paragraph", () => {
    expectLinearTime({
      prepare: (size) => {
        const doc = build(
          "# T\n\n" + "> [!NOTE]\n> Careful.\n\n".repeat(size) + "Text.\n",
        );
        return () => findIntro({ ...doc });
      },
      probe: { size: 3000, limitMs: 400 },
      sizes: [250, 500, 2000],
      ...limits,
    });
  });

  it("thousands of headings (skip)", () => {
    expectLinearTime({
      prepare: (size) => {
        const doc = build("# T\n\n" + "## A\n\n### B\n\n".repeat(size));
        return () => findHeadingSkip({ ...doc });
      },
      probe: { size: 12000, limitMs: 100 },
      sizes: [1000, 3000, 24000],
      ...limits,
      largeLimitMs: 300,
    });
  });

  it("thousands of headings (sections)", () => {
    const extractor = createShapeSectionsExtractor();
    expectLinearTime({
      prepare: (size) => {
        const doc = build("## Section name\n\n".repeat(size));
        return () => extractor.extract({ ...doc });
      },
      probe: { size: 12000, limitMs: 100 },
      sizes: [2000, 6000, 24000],
      ...limits,
      largeLimitMs: 300,
    });
  });

  // The tag is at most 1,000 characters, so this is a guard against regex
  // blow-up on a mismatched, long argument, not a size-scaling proof.
  it("long heading tag arguments", () => {
    const extractor = createShapeSectionsExtractor();
    expectLinearTime({
      prepare: (size) => {
        const arg = "a".repeat(900);
        const doc = build(`## {{% heading "${arg}" >}}\n\n`.repeat(size));
        return () => extractor.extract({ ...doc });
      },
      probe: { size: 300, limitMs: 60 },
      sizes: [100, 200, 400],
      ...limits,
    });
  });
});
