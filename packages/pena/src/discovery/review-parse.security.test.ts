import { expectFasterThan } from "@tulis/testkit";
import { describe, expect, it } from "vitest";
import { parseReviewFile } from "./review-parse.js";
import { MAX_REVIEW_BYTES, MAX_REVIEW_ENTRIES } from "./review-types.js";

describe("parseReviewFile: limits", () => {
  it("refuses a file just over the byte limit without building it into a tree", () => {
    const text = "#".repeat(MAX_REVIEW_BYTES + 1);
    const before = process.memoryUsage().arrayBuffers;
    const result = parseReviewFile(text);
    expect(result.errors).toHaveLength(1);
    expect(result.errors[0]?.message).toContain("larger than the limit");
    expect(process.memoryUsage().arrayBuffers - before).toBeLessThan(
      MAX_REVIEW_BYTES / 4,
    );
    // Alone on a quiet Mac: about 1.2 ms. The limit is more than 80 times that.
    expectFasterThan(() => parseReviewFile(text), 100, {
      label: "refusing a file over the byte limit",
    });
  });

  it("measures the limit in bytes, not characters", () => {
    const text = `#${"é".repeat(MAX_REVIEW_BYTES / 2)}`;
    expect(text.length).toBeLessThan(MAX_REVIEW_BYTES);
    expect(parseReviewFile(text).errors[0]?.message).toContain(
      "larger than the limit",
    );
  });

  it("refuses more than the most entries, without checking each", () => {
    const text = `version: 1\ncandidates: [${"{},".repeat(MAX_REVIEW_ENTRIES + 1)}]\n`;
    const result = parseReviewFile(text);
    expect(result.errors.map((e) => e.message)).toEqual([
      `candidates can have at most ${String(MAX_REVIEW_ENTRIES)} entries.`,
    ]);
    const added = parseReviewFile(
      `version: 1\nadded: [${"{},".repeat(MAX_REVIEW_ENTRIES + 1)}]\n`,
    );
    expect(added.errors[0]?.message).toContain("added can have at most");
  });

  it("accepts exactly the most entries", () => {
    const text = `version: 1\ncandidates: [${"1,".repeat(MAX_REVIEW_ENTRIES)}]\n`;
    const result = parseReviewFile(text);
    // Each entry is not a map, so errors are reported, but capped.
    expect(result.errors.length).toBeLessThanOrEqual(21);
    expect(result.errors.at(-1)?.message).toMatch(/more problems not shown/);
    // Alone on a quiet Mac: about 80 ms. The limit is more than 30 times that.
    expectFasterThan(() => parseReviewFile(text), 3000, {
      label: "parsing exactly the most entries",
    });
  });

  it("refuses an alias bomb", () => {
    const text = [
      "version: 1",
      "x0: &a0 [a, a, a, a, a, a, a, a, a, a]",
      ...Array.from(
        { length: 12 },
        (_, i) =>
          `x${String(i + 1)}: &a${String(i + 1)} [${Array.from({ length: 10 }, () => `*a${String(i)}`).join(", ")}]`,
      ),
      "",
    ].join("\n");
    const result = parseReviewFile(text);
    expect(result.errors).toHaveLength(1);
    expect(result.errors[0]?.message).toMatch(/alias/);
  });

  it("refuses deep nesting", () => {
    const text = `version: 1\ncandidates: ${"[".repeat(2000)}${"]".repeat(2000)}\n`;
    const result = parseReviewFile(text);
    expect(result.errors).toHaveLength(1);
    expect(result.errors[0]?.message).toMatch(/nesting is too deep/);
  });

  it("refuses tags other than the standard ones", () => {
    const result = parseReviewFile("version: 1\nadded: !!binary aGk=\n");
    expect(result.errors).toHaveLength(1);
  });

  it("never puts a long unknown key into an error in full", () => {
    const key = "k".repeat(5000);
    const result = parseReviewFile(`version: 1\n${key}: 1\n`);
    expect(result.errors).toHaveLength(1);
    expect(result.errors[0]?.message.length).toBeLessThan(200);
  });

  it("does not echo file text in a decision error", () => {
    const secret = "TOP-SECRET-TEXT";
    const result = parseReviewFile(
      [
        "version: 1",
        "candidates:",
        '  - key: "kolo"',
        `    decision: ${secret}`,
        '    id: "kolo"',
        "    kind: synonym",
        '    variants: ["aa", "bb"]',
        "",
      ].join("\n"),
    );
    expect(result.errors).toHaveLength(1);
    expect(JSON.stringify(result.errors)).not.toContain(secret);
  });
});
