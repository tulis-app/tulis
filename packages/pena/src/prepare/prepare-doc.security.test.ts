import { describe, expect, it } from "vitest";
import { expectFasterThan, expectLinearTime } from "@tulis/testkit";
import { findHugoCodeRanges } from "../markdown/hugo-code-ranges.js";
import { prepareDoc } from "./prepare-doc.js";
import { preparedDoc } from "../test-support/prepared-doc.js";

describe("failures", () => {
  it("turns a parser exception into a preparation-error skip", () => {
    const result = prepareDoc("Git Hub <b>**\n---\n", "mdx");
    expect(result).toEqual({
      kind: "skipped",
      syntax: "mdx",
      reason: "preparation-error",
      message: undefined,
      line: undefined,
      column: undefined,
    });
  });

  it("skips a too-deep doc with the parser's message", () => {
    const result = prepareDoc("> ".repeat(200) + "text\n", "markdown");
    expect(result).toMatchObject({ kind: "skipped", reason: "too-deep" });
  });
});

describe("ignore comments", () => {
  it("leaves no blocks when one comment covers everything", () => {
    const doc = preparedDoc(
      "<!-- tulis-ignore-start -->\n\nOne.\n\n# Two\n\n| a |\n| - |\n| b |\n\n<!-- tulis-ignore-end -->\n",
    );
    expect(doc.blocks).toEqual([]);
  });
});

describe("warnings", () => {
  it("carry no doc text", () => {
    const secret = "SECRET-PHRASE";
    const doc = preparedDoc(
      "---\ntitle: " +
        secret +
        "\ntitle: again\n---\n\n<!-- tulis-ignore-end -->\n\n<!-- tulis-ignore " +
        secret +
        " -->\n\n<!-- tulis-ignore-start " +
        secret +
        " -->\n\nText " +
        secret +
        ".\n",
    );
    expect(doc.warnings.length).toBeGreaterThan(1);
    for (const warning of doc.warnings) {
      expect(Object.keys(warning).sort()).toEqual(
        warning.from === "ignore"
          ? ["code", "column", "from", "line"]
          : ["code", "from", "line"],
      );
      expect(JSON.stringify(warning)).not.toContain(secret);
    }
  });
});

describe("timing", () => {
  it("stays linear for many short paragraphs", () => {
    expectLinearTime({
      prepare: (size) => {
        const text = "A short one.\n\n".repeat(size);
        return () => prepareDoc(text, "markdown");
      },
      probe: { size: 250, limitMs: 300 },
      sizes: [500, 1000, 4000],
      smallLimitMs: 500,
      largeLimitMs: 3000,
      slack: 2,
      floorMs: 50,
    });
  });

  // A guard, not a proof: a plain scan of all ranges per sentence is only
  // a few million steps at this size, too fast for this test to catch. A
  // per-sentence line count that slices the source does fail the growth
  // check. Sizes are 16 times apart and slack is 2, so a quadratic step (256
  // times) fails against the 32 times allowed. Alone this takes about 20 ms
  // at 250 units and 300 ms at 4,000; the absolute limits leave at least 20
  // times for a busy machine or a slow CI runner.
  it("stays linear with an ignore comment before every other paragraph", () => {
    expectLinearTime({
      prepare: (size) => {
        const text = "<!-- tulis-ignore -->\nDrop one.\n\nKeep one.\n\n".repeat(
          size,
        );
        return () => prepareDoc(text, "markdown");
      },
      probe: { size: 250, limitMs: 500 },
      sizes: [250, 1000, 4000],
      smallLimitMs: 500,
      largeLimitMs: 6000,
      slack: 2,
      floorMs: 50,
    });
  });
});

describe("frontmatter title parsing", () => {
  const hostile: [string, string][] = [
    ["link brackets", "[](".repeat(333) + "["],
    ["bracket pairs", "[a](b".repeat(200)],
    ["nested emphasis", "*_".repeat(500)],
    ["backticks", "`".repeat(999) + "a"],
    ["entities", "&#35;&amp;".repeat(90)],
  ];
  for (const [name, title] of hostile) {
    it("finishes quickly and does not throw for " + name, () => {
      const text =
        "---\ntitle: '" + title.slice(0, 990).replaceAll("'", "") + "'\n---\n";
      const doc = prepareDoc(text, "markdown");
      expect(doc.kind).toBe("prepared");
      if (doc.kind === "prepared") {
        expect(doc.title?.from).toBe("frontmatter");
      }
      expectFasterThan(() => prepareDoc(text, "markdown"), 1000, {
        label: "hostile title",
      });
    });
  }

  it("handles an mdx doc with a hostile title", () => {
    const doc = prepareDoc("---\ntitle: '<b>**{'\n---\n", "mdx");
    expect(doc.kind).toBe("prepared");
  });
});

describe("Hugo highlight ranges", () => {
  const cases: [string, string][] = [
    ["open tags alternating with text", "{{< highlight y >}}\nx\n"],
    ["unclosed open tags", "{{< highlight y >}}\n"],
  ];
  for (const [name, unit] of cases) {
    it("stays linear for " + name, () => {
      expectLinearTime({
        prepare: (size) => {
          const text = unit.repeat(size);
          return () => prepareDoc(text, "markdown");
        },
        // An end-to-end guard: the parser dominates the time here, and the
        // direct tests below are the proof that our range search is linear.
        // Alone: about 10 ms at 250, 20 ms at 500, 75 ms at 2,000. The parser
        // gets disproportionately slower above about 4,000 units, so the
        // largest size stays at 2,000. Sizes are 4 times apart and slack is 3,
        // so a quadratic step (16 times) still fails against the 12 allowed.
        probe: { size: 250, limitMs: 300 },
        sizes: [500, 1000, 2000],
        smallLimitMs: 1000,
        largeLimitMs: 2000,
        slack: 3,
        floorMs: 100,
      });
    });
  }

  for (const [name, unit] of cases) {
    // The parser takes nearly all of prepareDoc's time above, so a slowdown in
    // the range search alone would hide there. This times the search by itself:
    // alone it takes about 0.3 ms at 4,000 units and 5 ms at 64,000. Sizes are
    // 16 times apart and slack is 2, so a quadratic step fails the growth check.
    it("finds ranges in linear time for " + name, () => {
      expectLinearTime({
        prepare: (size) => {
          const text = unit.repeat(size);
          return () => findHugoCodeRanges(text);
        },
        probe: { size: 4000, limitMs: 100 },
        sizes: [4000, 16000, 64000],
        smallLimitMs: 100,
        largeLimitMs: 1000,
        slack: 2,
        // Alone 4 ms at 64,000; 100 ms is 20 times that.
        floorMs: 100,
      });
    });
  }

  it("stays correct with 4,000 opening tags and one closing tag", () => {
    const text =
      "{{< highlight y >}}\nx\n".repeat(4000) +
      "{{< /highlight >}}\n\nOutside.\n";
    const doc = preparedDoc(text);
    expect(doc.blocks.flatMap((b) => b.sentences.map((s) => s.text))).toEqual([
      "Outside.",
    ]);
  });
});
