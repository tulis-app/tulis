import { createHash } from "node:crypto";
import { resolve, sep } from "node:path";
import { describe, expect, it } from "vitest";
import { resolvePageInside, samplePages } from "./sample-pages.ts";

function sha(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

const PATHS = ["docs/a.md", "docs/b.md", "docs/c.mdx", "docs/d.md", "e.md"];

describe("samplePages", () => {
  it("takes the paths with the lowest hashes, sorted by path", () => {
    const expected = PATHS.map((path) => ({ path, hash: sha(path) }))
      .sort((a, b) => (a.hash < b.hash ? -1 : 1))
      .slice(0, 2)
      .map((entry) => entry.path)
      .sort();
    expect(samplePages(PATHS, 2)).toEqual(expected);
  });

  it("gives the same answer in any input order", () => {
    const reversed = [...PATHS].reverse();
    expect(samplePages(reversed, 3)).toEqual(samplePages(PATHS, 3));
  });

  it("returns every path, sorted, when count is larger than the list", () => {
    expect(samplePages(["b.md", "a.md"], 10)).toEqual(["a.md", "b.md"]);
  });

  it("counts duplicates once", () => {
    expect(samplePages(["a.md", "a.md", "b.md"], 5)).toEqual(["a.md", "b.md"]);
    expect(samplePages(["a.md", "a.md"], 5)).toEqual(["a.md"]);
  });

  it("returns nothing for an empty list or a zero count", () => {
    expect(samplePages([], 3)).toEqual([]);
    expect(samplePages(PATHS, 0)).toEqual([]);
  });
});

describe("resolvePageInside", () => {
  // resolve adds the drive letter on Windows, as resolvePageInside does.
  const root = resolve(sep, "tmp", "copy");

  it("resolves a normal page under the root", () => {
    expect(resolvePageInside(root, "docs/a/b.md")).toBe(
      resolve(root, "docs", "a", "b.md"),
    );
  });

  it.each([
    ["a parent folder", "docs/../../evil.md"],
    ["a parent folder that stays inside", "docs/../a.md"],
    ["a leading parent folder", "../evil.md"],
    ["an absolute path", "/etc/passwd"],
    ["a leading dash", "-rf/a.md"],
    ["a backslash", "docs\\a.md"],
    ["a NUL", "docs/a\0.md"],
    ["an empty segment", "docs//a.md"],
    ["an empty path", ""],
  ])("refuses %s", (_name, page) => {
    expect(() => resolvePageInside(root, page)).toThrow(/not safe/);
  });
});
