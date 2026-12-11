import { describe, expect, it } from "vitest";
import { procedureNumbering, readStepNumber } from "./numbering.js";

describe("readStepNumber", () => {
  it.each([
    ["a dot marker", "1. Go", 0, 1],
    ["a parenthesis marker", "2) Go", 0, 2],
    ["nine digits", "123456789. Go", 0, 123456789],
    ["a number inside a quote at the given offset", "> 7. Go", 2, 7],
  ])("reads %s", (_label, source, offset, expected) => {
    expect(readStepNumber(source, offset)).toBe(expected);
  });

  it.each([
    ["a ten digit run", "1234567890. Go", 0],
    ["text with no digits", "- Go", 0],
    ["digits with no marker", "12 Go", 0],
    ["a digit run at the very end of the source", "abc 12", 4],
    ["an offset past the end", "1.", 5],
    ["a negative offset", "1.", -1],
  ])("rejects %s", (_label, source, offset) => {
    expect(readStepNumber(source, offset)).toBeUndefined();
  });
});

describe("procedureNumbering", () => {
  it("finds all ones", () => {
    expect(procedureNumbering([1, 1, 1])).toBe("all-ones");
  });
  it.each([[[1, 2, 3]], [[4, 5, 6]], [[0, 1]]])("%j is sequential", (list) => {
    expect(procedureNumbering(list)).toBe("sequential");
  });
  it.each([[[1]], [[]], [[1, 3, 4]], [[1, 1, 2]], [[2, 2]], [[1, undefined]]])(
    "%j has no pattern",
    (list) => {
      expect(procedureNumbering(list)).toBeUndefined();
    },
  );
});
