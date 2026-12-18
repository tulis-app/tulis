import { expectLinearTime } from "@tulis/testkit";
import { describe, expect, it } from "vitest";
import { findMarkupRanges } from "./markup-spans.js";

/** Runs the scan over text built from a repeated piece, on one line or many. */
function linearOn(
  piece: string,
  options: { readonly separator?: string } = {},
): void {
  const separator = options.separator ?? "";
  expectLinearTime({
    prepare: (size) => {
      const text = Array.from(
        { length: Math.ceil(size / (piece.length + separator.length)) },
        () => piece,
      ).join(separator);
      return () => findMarkupRanges(text);
    },
    probe: { size: 200_000, limitMs: 1000 },
    sizes: [50_000, 100_000, 200_000],
    smallLimitMs: 1000,
    largeLimitMs: 2000,
    slack: 4,
    floorMs: 1000,
  });
}

describe("findMarkupRanges timing", () => {
  it("is linear on one line of link openers", () => {
    linearOn("](");
  });

  it("is linear on many lines of link openers", () => {
    linearOn("](", { separator: "\n" });
  });

  it("is linear on one line of template openers with no closer", () => {
    linearOn("{{ ");
    linearOn("{% ");
  });

  // A guard: a closer search that runs past the line end would read the rest
  // of the text for every line.
  it("is linear on many lines of template openers with no closer", () => {
    linearOn("{{", { separator: "\n" });
    linearOn("{%", { separator: "\n" });
  });

  it("is linear on a run of less-than signs and tag openers", () => {
    linearOn("<");
    linearOn("<a");
    linearOn("<a", { separator: "\n" });
  });

  it("is linear on a line of web addresses", () => {
    linearOn("https://a.example/x ");
    linearOn("www.");
  });

  it("is linear on one very long web address", () => {
    expectLinearTime({
      prepare: (size) => {
        const text = "https://example.com/" + "a".repeat(size);
        return () => findMarkupRanges(text);
      },
      probe: { size: 200_000, limitMs: 1000 },
      sizes: [50_000, 100_000, 200_000],
      smallLimitMs: 1000,
      largeLimitMs: 2000,
      slack: 4,
      floorMs: 1000,
    });
  });

  it("is linear on a line of opening parentheses after a link opener", () => {
    expectLinearTime({
      prepare: (size) => {
        const text = "[a](" + "(".repeat(size);
        return () => findMarkupRanges(text);
      },
      probe: { size: 200_000, limitMs: 1000 },
      sizes: [50_000, 100_000, 200_000],
      smallLimitMs: 1000,
      largeLimitMs: 2000,
      slack: 4,
      floorMs: 1000,
    });
  });

  it("is linear on many reference definition starts", () => {
    linearOn("[a", { separator: "\n" });
    linearOn("[a]:", { separator: "\n" });
  });
});

describe("findMarkupRanges hostile input", () => {
  it("scans 100,000 link openers without throwing", () => {
    const text = "](".repeat(100_000);
    const ranges = findMarkupRanges(text);
    expect(ranges).toEqual([{ start: 0, end: text.length }]);
  });

  it("never gives a range past the text or an empty range", () => {
    const text = "{{ <a ](x https://y\r\n[r]: z\n<";
    for (const range of findMarkupRanges(text)) {
      expect(range.start).toBeLessThan(range.end);
      expect(range.end).toBeLessThanOrEqual(text.length);
    }
  });
});
