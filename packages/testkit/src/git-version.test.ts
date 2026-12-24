import { execFileSync } from "node:child_process";
import { describe, expect, it } from "vitest";
import { isGitAtLeast } from "./git-version.js";

describe("isGitAtLeast", () => {
  it("compares the major number, then the minor number", () => {
    // Every git Tulis works with is 2.25 or newer.
    expect(isGitAtLeast(2, 25)).toBe(true);
    expect(isGitAtLeast(1, 99)).toBe(true);
    expect(isGitAtLeast(2, 999)).toBe(false);
    expect(isGitAtLeast(99, 0)).toBe(false);
  });

  it("counts the version itself, and not the next one", () => {
    const version = execFileSync("git", ["--version"], { encoding: "utf8" });
    const [major = 0, minor = 0] = (version.match(/\d+/g) ?? []).map(Number);
    expect(isGitAtLeast(major, minor)).toBe(true);
    expect(isGitAtLeast(major, minor + 1)).toBe(false);
  });
});
