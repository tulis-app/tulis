import { describe, expect, it } from "vitest";
import { expectLinearTime } from "@tulis/testkit";
import { preparedDoc } from "../test-support/prepared-doc.js";
import type { Extractor } from "./extractor.js";
import { MAX_EVIDENCE_LENGTH } from "./observation.js";
import { createExtractorRegistry } from "./registry.js";
import { runExtractors } from "./run-extractors.js";

/** Evidence of one finding at [start, end) in a one-paragraph doc. */
function evidenceAt(text: string, start: number, end: number): string {
  const doc = preparedDoc(text + "\n");
  const extractor: Extractor = {
    id: "term.e",
    scope: "sentence",
    extract: () => [{ dimension: "term.x", value: "v", range: { start, end } }],
  };
  const result = runExtractors(createExtractorRegistry([extractor]), doc);
  return result.observations[0]?.text ?? "";
}

/** "word01 word02 ..." text of a given length, with one marker word placed. */
function filler(length: number): string {
  let out = "";
  for (let i = 0; out.length < length; i += 1) {
    out += "w" + String(i % 100).padStart(2, "0") + "x ";
  }
  return out.slice(0, length);
}

describe("evidence window", () => {
  it("shows a match at character 180 of a 230-character line", () => {
    const text = filler(180) + "logged in" + filler(41).slice(0, 41);
    expect(text.length).toBe(230);
    const got = evidenceAt(text, 180, 189);
    expect(got.startsWith("...")).toBe(true);
    expect(got.indexOf("logged in")).toBeGreaterThan(0);
    expect(got.indexOf("logged in")).toBeLessThan(100);
    // Not mid-word: the text after the marker starts a word of the line.
    const body = got.slice(3);
    expect(text.includes(" " + body.slice(0, 10))).toBe(true);
  });

  it("keeps a short sentence as it is", () => {
    const text = "Open the app and log in to start.";
    expect(evidenceAt(text, 20, 26)).toBe(text);
  });

  it("keeps the start of the unit when the match ends at character 90, cuts at 91", () => {
    const text = filler(200);
    expect(text[89]).toBeDefined();
    expect(evidenceAt(text, 85, 90)).toBe(text.trim());
    const cut = evidenceAt(text, 86, 91);
    expect(cut.startsWith("...")).toBe(true);
  });

  it("puts the boundary at 90 even when the text has no spaces to hide it", () => {
    // Character 89 and 90 are both letters, so a boundary off by one shows.
    const text = "a".repeat(200);
    expect(evidenceAt(text, 85, 90)).toBe(text);
    expect(evidenceAt(text, 86, 91).startsWith("...")).toBe(true);
  });

  it("counts a run of spaces and newlines before the match as one character", () => {
    const words = filler(60).trimEnd();
    // 60 collapsed characters, then a long gap, then the match: still early.
    const gap = " ".repeat(150);
    const text = words + gap + "logged in tail";
    const start = text.indexOf("logged");
    expect(evidenceAt(text, start, start + 9)).toBe(words + " logged in tail");
    // Many characters of text, then the match ends past 90 collapsed ones.
    const late = filler(100).trimEnd() + gap + "logged in tail";
    const lateStart = late.indexOf("logged");
    expect(evidenceAt(late, lateStart, lateStart + 9).startsWith("...")).toBe(
      true,
    );
  });

  it("counts a line break inside a paragraph as one character", () => {
    const lines = Array.from({ length: 12 }, () => "w00x w01x w02x");
    const text = lines.join("\n") + "\nlogged in tail";
    const start = text.indexOf("logged");
    const got = evidenceAt(text, start, start + 9);
    expect(got.includes("\n")).toBe(false);
    expect(got.startsWith("...")).toBe(true);
    expect(got.endsWith("logged in tail")).toBe(true);
  });

  it("stays within 300 characters, marker included, for a match near the end", () => {
    const text = filler(1000) + "logged in";
    const got = evidenceAt(text, 1000, 1009);
    expect(got.length).toBeLessThanOrEqual(MAX_EVIDENCE_LENGTH);
    expect(got.startsWith("...")).toBe(true);
    expect(got.endsWith("logged in")).toBe(true);
  });

  it("never splits a surrogate pair at the cut", () => {
    const emoji = String.fromCodePoint(0x1f600);
    const text = "a".repeat(100) + emoji + "b".repeat(300);
    for (let shift = 0; shift < 4; shift += 1) {
      const got = evidenceAt(text, 140 + shift, 150 + shift);
      for (let i = 0; i < got.length; i += 1) {
        const code = got.charCodeAt(i);
        if (code >= 0xd800 && code <= 0xdbff) {
          const next = got.charCodeAt(i + 1);
          expect(next >= 0xdc00 && next <= 0xdfff).toBe(true);
          i += 1;
        } else {
          expect(code >= 0xdc00 && code <= 0xdfff).toBe(false);
        }
      }
    }
    const atEnd = evidenceAt("a".repeat(299) + emoji + " tail", 0, 3);
    expect(atEnd).toBe("a".repeat(299));
  });

  it(
    "makes evidence for many findings in a 1,000,000-character unit in linear time",
    { timeout: 30_000 },
    () => {
      expectLinearTime({
        prepare: (size) => {
          const text = filler(size);
          const doc = preparedDoc(text + "\n");
          const count = 400;
          const extractor: Extractor = {
            id: "term.e",
            scope: "sentence",
            extract: (sentence) =>
              Array.from({ length: count }, (_, i) => {
                const start =
                  sentence.source.start +
                  Math.floor(
                    ((sentence.source.end - sentence.source.start - 10) * i) /
                      count,
                  );
                return {
                  dimension: "term.x",
                  value: "v",
                  range: { start, end: start + 5 },
                };
              }),
          };
          const registry = createExtractorRegistry([extractor]);
          return () => runExtractors(registry, doc);
        },
        probe: { size: 20_000, limitMs: 400 },
        sizes: [250_000, 500_000, 1_000_000],
        smallLimitMs: 400,
        largeLimitMs: 1000,
        slack: 3,
        floorMs: 300,
      });
    },
  );

  it(
    "reads a bounded stretch for a unit made of a huge whitespace run",
    { timeout: 30_000 },
    () => {
      // Without the read budget each finding would walk the whole run.
      const text = "start" + " ".repeat(1_000_000) + "tail logged in here";
      const doc = preparedDoc(text + "\n");
      const first = text.indexOf("logged");
      const extractor: Extractor = {
        id: "term.e",
        scope: "sentence",
        extract: () =>
          Array.from({ length: 400 }, () => ({
            dimension: "term.x",
            value: "v",
            range: { start: first, end: first + 9 },
          })),
      };
      const registry = createExtractorRegistry([extractor]);
      const started = performance.now();
      const result = runExtractors(registry, doc);
      expect(performance.now() - started).toBeLessThan(1000);
      expect(result.observations[0]?.text).toContain("logged in here");
    },
  );
});
