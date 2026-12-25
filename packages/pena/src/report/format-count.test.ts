import { describe, expect, it } from "vitest";
import { formatCount, formatPlural } from "./format-count.js";

describe("formatCount", () => {
  it("adds commas in a fixed English format", () => {
    expect(formatCount(0)).toBe("0");
    expect(formatCount(1)).toBe("1");
    expect(formatCount(999)).toBe("999");
    expect(formatCount(1727)).toBe("1,727");
    expect(formatCount(1234567)).toBe("1,234,567");
  });
});

describe("formatPlural", () => {
  it("uses the singular only for exactly 1", () => {
    expect(formatPlural(0, "doc")).toBe("0 docs");
    expect(formatPlural(1, "doc")).toBe("1 doc");
    expect(formatPlural(2, "doc")).toBe("2 docs");
    expect(formatPlural(1727, "doc")).toBe("1,727 docs");
  });

  it("takes an explicit plural", () => {
    expect(formatPlural(1, "match", "matches")).toBe("1 match");
    expect(formatPlural(2, "match", "matches")).toBe("2 matches");
  });
});
