import { describe, expect, it } from "vitest";
import {
  codeSpan,
  safeCodeSpan,
  escapeMarkdownText,
  markdownLink,
} from "./markdown-escape.js";

const ELLIPSIS = String.fromCodePoint(0x2026);
const FFFD = String.fromCodePoint(0xfffd);

describe("escapeMarkdownText", () => {
  it("backslash-escapes the characters that can change Markdown", () => {
    const syntax = "\\`*_[]()<>&|!#~";
    expect(escapeMarkdownText(`a${syntax}`)).toBe(
      "a" + Array.from(syntax, (c) => "\\" + c).join(""),
    );
  });

  it("leaves an underscore between two letters or digits plain", () => {
    const cjk = String.fromCodePoint(0x4e2d);
    const accent = String.fromCodePoint(0xe9);
    const astral = String.fromCodePoint(0x1d400);
    expect(escapeMarkdownText("feature_gate")).toBe("feature_gate");
    expect(escapeMarkdownText("a_b_c")).toBe("a_b_c");
    expect(escapeMarkdownText("1_2")).toBe("1_2");
    expect(escapeMarkdownText("a_2")).toBe("a_2");
    expect(escapeMarkdownText(`${cjk}_${cjk}`)).toBe(`${cjk}_${cjk}`);
    expect(escapeMarkdownText(`${accent}_${accent}`)).toBe(
      `${accent}_${accent}`,
    );
    expect(escapeMarkdownText(`${astral}_${astral}`)).toBe(
      `${astral}_${astral}`,
    );
  });

  it("escapes every other underscore", () => {
    expect(escapeMarkdownText("_")).toBe("\\_");
    expect(escapeMarkdownText("_a")).toBe("\\_a");
    expect(escapeMarkdownText("a_")).toBe("a\\_");
    expect(escapeMarkdownText("_a_b")).toBe("\\_a_b");
    expect(escapeMarkdownText("a_b_")).toBe("a_b\\_");
    expect(escapeMarkdownText("a__b")).toBe("a\\_\\_b");
    expect(escapeMarkdownText("a__b__c")).toBe("a\\_\\_b\\_\\_c");
    expect(escapeMarkdownText("__init__")).toBe("\\_\\_init\\_\\_");
    expect(escapeMarkdownText("a_ b")).toBe("a\\_ b");
    expect(escapeMarkdownText("a _b")).toBe("a \\_b");
    expect(escapeMarkdownText("a_-b")).toBe("a\\_-b");
    expect(escapeMarkdownText("a_*b")).toBe("a\\_\\*b");
    expect(escapeMarkdownText("a*_b")).toBe("a\\*\\_b");
    expect(escapeMarkdownText("(_)")).toBe("\\(\\_\\)");
    // The zero-width space that splits autolinks is not a letter.
    expect(escapeMarkdownText("www_a.b")).toBe("www_a.b");
    expect(escapeMarkdownText("www._b")).toContain("\\_b");
  });

  it("leaves readable punctuation alone", () => {
    const plain = "a.b/c:d'e\"f-g,h;i?j%k$l^m{n}o=p+q@r";
    expect(
      escapeMarkdownText(plain).replaceAll(String.fromCodePoint(0x200b), ""),
    ).toBe(plain);
  });

  it("escapes a start that would open a nested list", () => {
    expect(escapeMarkdownText("1. x")).toBe("1\\. x");
    expect(escapeMarkdownText("12) x")).toBe("12\\) x");
    expect(escapeMarkdownText("- x")).toBe("\\- x");
    expect(escapeMarkdownText("+ x")).toBe("\\+ x");
    expect(escapeMarkdownText("= x")).toBe("\\= x");
    expect(escapeMarkdownText("-")).toBe("\\-");
  });

  it("leaves list-like text alone when it is not at the start", () => {
    expect(escapeMarkdownText("a - b + c = d")).toBe("a - b + c = d");
    expect(escapeMarkdownText("v1. x")).toBe("v1. x");
    expect(escapeMarkdownText("1 x")).toBe("1 x");
    expect(escapeMarkdownText("2024")).toBe("2024");
  });

  it("leaves letters, digits and spaces alone", () => {
    expect(escapeMarkdownText("Sign in 2")).toBe("Sign in 2");
  });

  it("stops autolinks, tables, HTML and entities", () => {
    expect(escapeMarkdownText("a | b")).toBe("a \\| b");
    expect(escapeMarkdownText("<b>&lt;")).toBe("\\<b\\>\\&lt;");
  });

  it("splits www, http and email shapes with a zero-width space", () => {
    const zwsp = String.fromCodePoint(0x200b);
    expect(escapeMarkdownText("www.e.x")).toBe(`www${zwsp}.e.x`);
    expect(escapeMarkdownText("WWW.e.x")).toBe(`WWW${zwsp}.e.x`);
    expect(escapeMarkdownText("https://e.x")).toBe(`https:${zwsp}//e.x`);
    expect(escapeMarkdownText("a@b.c")).toBe(`a@${zwsp}b.c`);
    expect(escapeMarkdownText("awww.x")).toContain(zwsp);
    expect(escapeMarkdownText("http: //x")).not.toContain(zwsp);
  });

  it("replaces control characters and line breaks with a space", () => {
    const nul = String.fromCodePoint(0);
    const del = String.fromCodePoint(0x7f);
    const c1 = String.fromCodePoint(0x85);
    const ls = String.fromCodePoint(0x2028);
    const ps = String.fromCodePoint(0x2029);
    expect(
      escapeMarkdownText(`a\nb\r\nc${nul}d${del}e${c1}f${ls}g${ps}h`),
    ).toBe("a b  c d e f g h");
  });

  it("replaces bidi controls and the BOM with U+FFFD", () => {
    const chars = [0x200e, 0x200f, 0x202a, 0x202e, 0x2066, 0x2069, 0xfeff].map(
      (code) => String.fromCodePoint(code),
    );
    expect(escapeMarkdownText(chars.join(""))).toBe(FFFD.repeat(7));
  });

  it("replaces a lone surrogate with U+FFFD", () => {
    const lone = String.fromCodePoint(0xd800);
    expect(escapeMarkdownText(`a${lone}b`)).toBe(`a${FFFD}b`);
  });

  it("cuts at 200 code points with an ellipsis", () => {
    expect(escapeMarkdownText("a".repeat(200))).toBe("a".repeat(200));
    expect(escapeMarkdownText("a".repeat(201))).toBe(
      "a".repeat(200) + ELLIPSIS,
    );
    expect(escapeMarkdownText("a".repeat(10_000))).toHaveLength(201);
  });

  it("never cuts inside a surrogate pair", () => {
    const pair = String.fromCodePoint(0x1f600);
    const out = escapeMarkdownText(pair.repeat(250));
    expect(out).toBe(pair.repeat(200) + ELLIPSIS);
  });

  it("counts the cut after replacing characters", () => {
    expect(escapeMarkdownText("\n".repeat(300))).toBe(
      " ".repeat(200) + ELLIPSIS,
    );
  });
});

describe("markdownLink", () => {
  const lone = String.fromCodePoint(0xd800);

  it.each([
    [
      "links to the path with a line anchor",
      ["docs/a.md:3", "docs/a.md", 3],
      "[docs/a.md:3](docs/a.md#L3)",
    ],
    [
      "percent-encodes each segment and the extra characters",
      ["x", "a b/c(d)'e*f!g~h/i#j?k:l.md", 12],
      "[x](a%20b/c%28d%29%27e%2Af%21g%7Eh/i%23j%3Fk%3Al.md#L12)",
    ],
    [
      "does not let a path start a URL scheme",
      ["x", "javascript:alert(1)", 1],
      "[x](javascript%3Aalert%281%29#L1)",
    ],
    [
      "survives a lone surrogate in the path",
      ["x", `a${lone}b.md`, 1],
      "[x](a%EF%BF%BDb.md#L1)",
    ],
    [
      "escapes the link text",
      ["[x](y)", "a.md", 1],
      "[\\[x\\]\\(y\\)](a.md#L1)",
    ],
  ] as const)("%s", (_name, [text, path, line], expected) => {
    expect(markdownLink(text, path, line)).toBe(expected);
  });
});

describe("codeSpan", () => {
  it("wraps plain text in one backtick", () => {
    expect(codeSpan("1. 2. 3.")).toBe("`1. 2. 3.`");
  });

  it("uses a longer run than any inside the text", () => {
    expect(codeSpan("a`b")).toBe("``a`b``");
    expect(codeSpan("a``b")).toBe("```a``b```");
  });

  it("pads when the text starts or ends with a backtick or space", () => {
    expect(codeSpan("```")).toBe("```` ``` ````");
    expect(codeSpan("$ ")).toBe("` $  `");
    expect(codeSpan(" x")).toBe("`  x `");
  });
});

describe("safeCodeSpan", () => {
  it("wraps plain text like codeSpan", () => {
    expect(safeCodeSpan("none")).toBe("`none`");
    expect(safeCodeSpan("a_b")).toBe("`a_b`");
  });

  it("cleans control characters, bidi controls and long text", () => {
    expect(safeCodeSpan("a\nb")).toBe("`a b`");
    expect(safeCodeSpan(String.fromCodePoint(0x202e))).toBe(`\`${FFFD}\``);
    expect(safeCodeSpan("a".repeat(201))).toBe(
      "`" + "a".repeat(200) + ELLIPSIS + "`",
    );
  });

  it("is safe with backticks", () => {
    expect(safeCodeSpan("a`b")).toBe("``a`b``");
    expect(safeCodeSpan("`")).toBe("`` ` ``");
  });

  it("escapes a pipe in a table, and leaves it alone elsewhere", () => {
    expect(safeCodeSpan("a|b")).toBe("`a\\|b`");
    expect(safeCodeSpan("a|b", false)).toBe("`a|b`");
  });
});
