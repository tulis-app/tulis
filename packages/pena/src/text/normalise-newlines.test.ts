import { describe, expect, it } from "vitest";
import { normaliseNewlines } from "./normalise-newlines.js";

const BOM = String.fromCodePoint(0xfeff);

describe("normaliseNewlines", () => {
  it("drops one BOM at the start", () => {
    expect(normaliseNewlines(BOM + "a")).toBe("a");
  });

  it("drops only one BOM", () => {
    expect(normaliseNewlines(BOM + BOM + "a")).toBe(BOM + "a");
  });

  it("keeps a BOM that is not at the start", () => {
    expect(normaliseNewlines("a" + BOM + "b")).toBe("a" + BOM + "b");
  });

  it("turns every CRLF into LF", () => {
    expect(normaliseNewlines("a\r\nb\r\n")).toBe("a\nb\n");
  });

  it("keeps a lone CR", () => {
    expect(normaliseNewlines("a\rb\r")).toBe("a\rb\r");
  });

  it("turns only the CRLF pair in CR CR LF", () => {
    expect(normaliseNewlines("a\r\r\nb")).toBe("a\r\nb");
  });

  it("gives an empty string for an empty string", () => {
    expect(normaliseNewlines("")).toBe("");
  });
});
