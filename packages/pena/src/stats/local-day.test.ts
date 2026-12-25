import { describe, expect, it } from "vitest";
import { localDay } from "./local-day.js";

// Dates are built from local parts, so the answers hold in any time zone.
describe("localDay", () => {
  it("gives the local day with two-digit month and day", () => {
    expect(localDay(new Date(2026, 0, 5, 0, 0))).toBe("2026-01-05");
    expect(localDay(new Date(2026, 11, 31, 23, 59))).toBe("2026-12-31");
  });

  it("pads the year to four digits", () => {
    const early = new Date(2026, 1, 3);
    early.setFullYear(33);
    expect(localDay(early)).toBe("0033-02-03");
  });
});
