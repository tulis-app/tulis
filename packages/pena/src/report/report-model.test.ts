import { describe, expect, it } from "vitest";
import { REPORT_ONLY_CHECKS, isReportOnly } from "./report-model.js";

describe("isReportOnly", () => {
  it("holds exactly the language tag check", () => {
    expect([...REPORT_ONLY_CHECKS]).toEqual(["code.lang-tag"]);
  });

  it("is true for the language tag check", () => {
    expect(isReportOnly("code.lang-tag")).toBe(true);
  });

  it("matches the whole dimension name and nothing else", () => {
    for (const name of [
      "code.fence",
      "code.lang-name.shell",
      "code.lang-tag.x",
      "code.lang",
      "",
    ]) {
      expect(isReportOnly(name)).toBe(false);
    }
  });
});
