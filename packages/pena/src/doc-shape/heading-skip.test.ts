import { describe, expect, it } from "vitest";
import { prepareDoc } from "../prepare/prepare-doc.js";
import { findHeadingSkip } from "./heading-skip.js";

function skip(text: string): ReturnType<typeof findHeadingSkip> {
  const doc = prepareDoc(text, "markdown");
  if (doc.kind !== "prepared") {
    throw new Error("skipped");
  }
  return findHeadingSkip(doc);
}

describe("findHeadingSkip", () => {
  it.each([
    [
      "a jump on the heading that skips a level",
      "# T\n\n## A\n\n#### B\n",
      "jump",
    ],
    ["none when levels step by one", "# T\n\n## A\n\n### B\n\n## C\n", "none"],
    [
      "a jump when a frontmatter title is level 1",
      "---\ntitle: T\n---\n\n### A\n",
      "jump",
    ],
  ])("reports %s", (_label, text, expected) => {
    expect(skip(text)?.value).toBe(expected);
  });

  it("returns undefined when nothing was checked", () => {
    expect(skip("# T\n\nText.\n")).toBeUndefined();
    expect(skip("## A\n")).toBeUndefined();
  });
});
