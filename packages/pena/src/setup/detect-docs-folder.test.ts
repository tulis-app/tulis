import { expectLinearTime } from "@tulis/testkit";
import { describe, expect, it } from "vitest";
import { findDocsFolder, findLeftOutMostly } from "./detect-docs-folder.js";

/** `count` page paths directly inside `folder` ("" for the top). */
function pages(folder: string, count: number): string[] {
  const prefix = folder === "" ? "" : `${folder}/`;
  return Array.from(
    { length: count },
    (_, index) => `${prefix}p${String(index)}.md`,
  );
}

const RIGHT_TO_LEFT = String.fromCodePoint(0x202e);
const NEXT_LINE = String.fromCodePoint(0x85);

describe("findDocsFolder", () => {
  it("finds doc/ with other folders beside it", () => {
    expect(
      findDocsFolder([
        ...pages("doc/user", 60),
        ...pages("doc/admin", 30),
        ...pages("app", 5),
        ...pages("", 3),
      ]),
    ).toBe("doc");
  });

  it("stays at website/docs when an inner docs folder holds 42%", () => {
    expect(
      findDocsFolder([
        ...pages("website/docs/docs", 42),
        ...pages("website/docs/guides", 58),
        ...pages("website/blog", 10),
      ]),
    ).toBe("website/docs");
  });

  it("goes into docs/sources by the 95% rule after the name rule", () => {
    expect(
      findDocsFolder([
        ...pages("docs/sources/a", 50),
        ...pages("docs/sources/b", 49),
        ...pages("docs", 1),
        ...pages("", 20),
      ]),
    ).toBe("docs/sources");
  });

  it("follows one docs folder inside another", () => {
    expect(
      findDocsFolder([
        ...pages("packages/docs/content/docs/api", 20),
        ...pages("packages/docs/content/docs/guides", 20),
        ...pages("packages/docs", 2),
        ...pages("packages/core", 3),
      ]),
    ).toBe("packages/docs/content/docs");
  });

  it("finds source/ with one page outside", () => {
    expect(
      findDocsFolder([
        ...pages("source/a", 20),
        ...pages("source/b", 20),
        ...pages("", 1),
      ]),
    ).toBe("source");
  });

  it("keeps everything when pages are spread out", () => {
    expect(
      findDocsFolder([...pages("a", 5), ...pages("b", 5), ...pages("c", 5)]),
    ).toBeUndefined();
    expect(findDocsFolder([])).toBeUndefined();
    expect(findDocsFolder(pages("", 4))).toBeUndefined();
  });

  it.each([
    [50, 50, "docs"],
    [49, 51, undefined],
  ])("needs half for a docs folder (%i of 100)", (inside, outside, found) => {
    expect(
      findDocsFolder([...pages("docs", inside), ...pages("", outside)]),
    ).toBe(found);
  });

  it.each([
    [95, 5, "guide"],
    [94, 6, undefined],
  ])("needs 95% for another folder (%i)", (inside, outside, found) => {
    expect(
      findDocsFolder([...pages("guide", inside), ...pages("", outside)]),
    ).toBe(found);
  });

  it("takes the first in path order on a tie", () => {
    expect(findDocsFolder([...pages("b/docs", 5), ...pages("a/docs", 5)])).toBe(
      "a/docs",
    );
  });

  it("treats __proto__ and constructor as folder names", () => {
    expect(findDocsFolder(pages("__proto__/docs", 3))).toBe("__proto__/docs");
    expect(findDocsFolder(pages("constructor", 3))).toBe("constructor");
  });

  it.each([
    "*",
    "?",
    "[",
    "]",
    "{",
    "}",
    "(",
    ")",
    "!",
    "\\",
    ",",
    "+",
    "@",
    "|",
    RIGHT_TO_LEFT,
    NEXT_LINE,
    "\t",
  ])("stops above a folder name holding %j", (char) => {
    expect(findDocsFolder(pages(`site/a${char}b/docs`, 3))).toBe("site");
    expect(findDocsFolder(pages(`a${char}b`, 3))).toBeUndefined();
  });

  it("keeps within the config's pattern limits", () => {
    expect(findDocsFolder(pages("c:x", 3))).toBeUndefined();
    const longest = "a".repeat(500 - "/**/*.mdx".length);
    expect(findDocsFolder(pages(longest, 3))).toBe(longest);
    expect(findDocsFolder(pages(`${longest}a`, 3))).toBeUndefined();
  });

  it.each(["C:", "a: b", "c:x"])("stops above a top folder %j", (name) => {
    expect(findDocsFolder(pages(`${name}/docs`, 3))).toBeUndefined();
  });

  it("stops at the last parent whose pattern is short enough", () => {
    const long = "a".repeat(300);
    expect(findDocsFolder(pages(`${long}/${long}/docs`, 3))).toBe(long);
  });

  it("grows in step with the number of folders", { timeout: 30_000 }, () => {
    const paths = (count: number): string[] =>
      Array.from(
        { length: count },
        (_, index) => `top/f${String(index)}/docs/a/b/c.md`,
      );
    expectLinearTime({
      prepare: (size) => {
        const spread = paths(size);
        return () => [
          findDocsFolder(spread),
          findLeftOutMostly(spread, "docs"),
        ];
      },
      probe: { size: 1000, limitMs: 200 },
      sizes: [2000, 16_000],
      smallLimitMs: 300,
      largeLimitMs: 1000,
      slack: 4,
      floorMs: 600,
    });
  });

  it("looks only so many levels down", () => {
    const deep = Array.from({ length: 2000 }, () => "d").join("/");
    expect(findDocsFolder(pages(deep, 3))?.split("/")).toHaveLength(32);
  });
});

describe("findLeftOutMostly", () => {
  it("names the folder holding most of the left-out pages", () => {
    expect(
      findLeftOutMostly(
        [...pages("content/en/blog/x", 784), ...pages("content/en", 25)],
        "content/en/docs",
      ),
    ).toEqual({ folder: "content/en/blog", all: false });
  });

  it("says when it holds every one", () => {
    expect(findLeftOutMostly(pages("spec", 1), "docs")).toEqual({
      folder: "spec",
      all: true,
    });
  });

  it("does not take a shorter name for a parent of the docs folder", () => {
    expect(findLeftOutMostly(pages("doc", 2), "docs")).toEqual({
      folder: "doc",
      all: true,
    });
  });

  it("is undefined with no main folder", () => {
    expect(
      findLeftOutMostly([...pages("a", 2), ...pages("b", 2)], "docs"),
    ).toBeUndefined();
    expect(findLeftOutMostly(pages("", 3), "docs")).toBeUndefined();
    expect(findLeftOutMostly([], "docs")).toBeUndefined();
  });
});
