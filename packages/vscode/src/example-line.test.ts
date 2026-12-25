import { describe, expect, it } from "vitest";
import { findExampleLine } from "./example-line.js";

const lines = (text: string): string[] => text.split(" ");

describe("findExampleLine", () => {
  it("finds the line at the same number", () => {
    expect(findExampleLine(lines("a b c"), lines("a b c"), 1)).toBe(1);
  });

  it("finds a line that moved, ignoring the white space at its ends", () => {
    expect(findExampleLine(["new", "new", "\tb  "], ["a", " b"], 1)).toBe(2);
    expect(findExampleLine(["x  y"], ["x y"], 0)).toBeUndefined();
    expect(findExampleLine(["B"], ["b"], 0)).toBeUndefined();
  });

  it("takes the nearest of equal lines whose neighbours say nothing", () => {
    const main = lines("m m m m x");
    expect(findExampleLine(lines("x q q q q q x"), main, 4)).toBe(6);
    expect(findExampleLine(lines("q q x q q q q q q x"), main, 4)).toBe(2);
  });

  it("takes the earlier of two equally near, equally alike lines", () => {
    expect(findExampleLine(lines("x q x"), lines("m x"), 1)).toBe(0);
  });

  it("takes the one of two equally near whose neighbours agree more", () => {
    expect(findExampleLine(lines("x q x b"), lines("m x b"), 1)).toBe(2);
    expect(findExampleLine(lines("b x b x"), lines("m m x b"), 2)).toBe(1);
  });

  it("prefers agreeing neighbours to nearness among many equal lines", () => {
    const main = lines("intro > one two > end");
    const own = lines("> > > > > intro > one two > end");
    expect(findExampleLine(own, main, 1)).toBe(6);
    expect(findExampleLine(own, main, 4)).toBe(9);
  });

  it("keeps the same number only while its neighbours agree as well", () => {
    const main = lines("a x b");
    expect(findExampleLine(lines("q x q a x b"), main, 1)).toBe(4);
    expect(findExampleLine(lines("a x b a x b"), main, 1)).toBe(1);
    expect(findExampleLine(lines("a x q q x b"), main, 1)).toBe(1);
  });

  it("looks at three lines on each side and no further", () => {
    const main = lines("o p r t x");
    const own = lines("x q q q q q q q q p r t x q q q");
    expect(findExampleLine(own, main, 4)).toBe(12);
    const fourAway = lines("x q q q q q q q o q q q x q q q");
    expect(findExampleLine(fourAway, main, 4)).toBe(0);
    const threeAway = lines("x q q q q q q q q p q q x q q q");
    expect(findExampleLine(threeAway, main, 4)).toBe(12);
  });

  it.each([-1, 2, 1.5, Number.NaN])("finds nothing for line %d", (line) => {
    expect(findExampleLine(["a", "b"], ["a", "b"], line)).toBeUndefined();
  });

  it("finds nothing for an empty line or one that is gone", () => {
    expect(findExampleLine(["", "  "], ["  "], 0)).toBeUndefined();
    expect(findExampleLine(["a"], ["b"], 0)).toBeUndefined();
    expect(findExampleLine([], ["b"], 0)).toBeUndefined();
  });

  it("is quick on a page of 50,000 equal lines", () => {
    const page = Array.from({ length: 50_000 }, () => "> [!NOTE]");
    const start = performance.now();
    expect(findExampleLine(page, page, 25_000)).toBe(25_000);
    expect(performance.now() - start).toBeLessThan(1_000);
  });
});
