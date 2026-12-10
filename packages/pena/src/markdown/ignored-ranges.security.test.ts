import { describe, expect, it } from "vitest";
import { expectFasterThan } from "@tulis/testkit";
import { findIgnoredRanges, MAX_IGNORE_WARNINGS } from "./ignored-ranges.js";
import { parseMarkdown, type ParsedMarkdown } from "./parse-markdown.js";

const COUNT = 4_000;

// Alone each scan below takes 4 to 10 ms. The limit is 500 ms, more than 50
// times that, for a busy machine or a slow CI runner. Only the scan is timed;
// the parse happens before.
const SCAN_LIMIT_MS = 500;

function timedScan(
  parsed: ParsedMarkdown,
): ReturnType<typeof findIgnoredRanges> {
  let scan: ReturnType<typeof findIgnoredRanges> | undefined;
  expectFasterThan(
    () => {
      scan = findIgnoredRanges(parsed);
    },
    SCAN_LIMIT_MS,
    { label: "findIgnoredRanges" },
  );
  if (scan === undefined) {
    throw new Error("the scan did not run");
  }
  return scan;
}

function parse(text: string): ParsedMarkdown {
  const result = parseMarkdown(text, "markdown");
  if (result.kind !== "parsed") {
    throw new Error("failed to parse: " + result.problem);
  }
  return result;
}

describe("findIgnoredRanges on hostile input", () => {
  it("stays linear for stacked next comments", () => {
    const parsed = parse(
      "<!-- tulis-ignore -->\n".repeat(COUNT) + "The paragraph.\n",
    );
    const scan = timedScan(parsed);
    expect(scan.ignored).toHaveLength(COUNT);
    expect(
      scan.ignored.every(
        (r) => parsed.source.slice(r.start, r.end) === "The paragraph.",
      ),
    ).toBe(true);
    expect(scan.warnings).toEqual([]);
  });

  // Guard: the stack walk is linear today. A copy per end comment costs only
  // a few million steps at this size, too fast for any limit with this much
  // headroom to catch.
  it("handles deeply repeated nested starts and ends", () => {
    const parsed = parse(
      "<!-- tulis-ignore-start -->\n\n".repeat(COUNT) +
        "<!-- tulis-ignore-end -->\n\n".repeat(COUNT),
    );
    const scan = timedScan(parsed);
    expect(scan.ignored).toHaveLength(COUNT);
    expect(scan.warnings).toEqual([]);
  });

  it("handles many unclosed starts and caps the warnings", () => {
    const parsed = parse("<!-- tulis-ignore-start -->\n\n".repeat(COUNT));
    const scan = timedScan(parsed);
    expect(scan.ignored).toHaveLength(COUNT);
    expect(scan.warnings).toHaveLength(MAX_IGNORE_WARNINGS);
    expect(scan.moreWarnings).toBe(COUNT - MAX_IGNORE_WARNINGS);
  });

  it("handles many inline comments in one paragraph", () => {
    const parsed = parse("a <!-- tulis-ignore --> ".repeat(COUNT) + "end\n");
    const scan = timedScan(parsed);
    expect(scan.ignored).toEqual([]);
    expect(scan.warnings).toHaveLength(MAX_IGNORE_WARNINGS);
    expect(scan.moreWarnings).toBe(COUNT - MAX_IGNORE_WARNINGS);
  });
});
