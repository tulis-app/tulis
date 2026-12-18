import { describe, expect, it } from "vitest";
import { findMarkupRanges, isInMarkup } from "./markup-spans.js";

/** The text of each markup range, in order. */
function marked(text: string): string[] {
  return findMarkupRanges(text).map((range) =>
    text.slice(range.start, range.end),
  );
}

describe("findMarkupRanges links", () => {
  it("marks an inline link target and leaves the link text", () => {
    expect(marked("See [the guide](docs/guide.md) now.")).toEqual([
      "](docs/guide.md)",
    ]);
  });

  it("marks an image target and leaves the alt text", () => {
    expect(marked("![A login page](img/login.png) here")).toEqual([
      "](img/login.png)",
    ]);
  });

  it("keeps one level of nested parentheses in the target", () => {
    expect(marked("[x](https://x/a_(b)) after")).toEqual([
      "](https://x/a_(b))",
    ]);
  });

  it("runs an unclosed target to the end of the line", () => {
    expect(marked("[x](docs/a.md and more\nnext line")).toEqual([
      "](docs/a.md and more",
    ]);
  });

  it("marks a link target with a title", () => {
    expect(marked('[x](a.md "Some title") tail')).toEqual([
      '](a.md "Some title")',
    ]);
  });
});

describe("findMarkupRanges reference definitions", () => {
  it("marks the destination and title to the end of the line", () => {
    expect(marked('[guide]: docs/guide.md "The guide"\nProse here')).toEqual([
      'docs/guide.md "The guide"',
    ]);
  });

  it("allows up to three spaces before the label", () => {
    expect(marked("   [a]: b/c")).toEqual(["b/c"]);
  });

  it("does not treat four spaces as a definition", () => {
    expect(marked("    [a]: b/c")).toEqual([]);
  });

  it("leaves a footnote definition as prose", () => {
    expect(marked("[^1]: Click the button.")).toEqual([]);
  });

  it("leaves a label with nothing after the colon", () => {
    expect(marked("[a]:")).toEqual([]);
    expect(marked("[a]:   ")).toEqual([]);
  });

  it("leaves an empty label as prose", () => {
    expect(marked("[]: b")).toEqual([]);
  });
});

describe("findMarkupRanges addresses and tags", () => {
  it("marks a bare web address up to white space", () => {
    expect(marked("Go to https://example.com/a?b=1 today")).toEqual([
      "https://example.com/a?b=1",
    ]);
  });

  it("marks http and www addresses", () => {
    expect(marked("(http://a.example/x) and [www.c.example] ok")).toEqual([
      "http://a.example/x",
      "www.c.example",
    ]);
  });

  it("stops a bare address at each of its end marks", () => {
    expect(marked("http://a.example)tail")).toEqual(["http://a.example"]);
    expect(marked("www.a.example>tail")).toEqual(["www.a.example"]);
    expect(marked("www.a.example]tail")).toEqual(["www.a.example"]);
  });

  it("marks an autolink", () => {
    expect(marked("Mail <mailto:me@example.com> now")).toEqual([
      "<mailto:me@example.com>",
    ]);
  });

  it("marks an HTML tag with its attributes and leaves the text between tags", () => {
    expect(marked('<a href="x.md">Click</a>')).toEqual([
      '<a href="x.md">',
      "</a>",
    ]);
  });

  it("marks a comment or declaration opener", () => {
    expect(marked("a <!-- hidden --> b")).toEqual(["<!-- hidden -->"]);
  });

  it("does not mark a less-than sign before a space or digit", () => {
    expect(marked("if a < b and 3 <4 then")).toEqual([]);
  });

  it("runs an unclosed tag to the end of the line", () => {
    expect(marked('<a href="x.md\nnext')).toEqual(['<a href="x.md']);
  });
});

describe("findMarkupRanges template delimiters", () => {
  it("marks a Hugo shortcode", () => {
    expect(marked("Text {{< note >}} more")).toEqual(["{{< note >}}"]);
    expect(marked("{{% heading %}}")).toEqual(["{{% heading %}}"]);
  });

  it("marks a Liquid or Jinja tag", () => {
    expect(marked("a {% if x %} b")).toEqual(["{% if x %}"]);
  });

  it("runs an unclosed opener to the end of the line", () => {
    expect(marked("a {{ never closed\nnext {% also")).toEqual([
      "{{ never closed",
      "{% also",
    ]);
  });

  it("does not look for the closer on a later line", () => {
    expect(marked("{{ a\nb }}")).toEqual(["{{ a"]);
  });

  it("leaves a single brace as prose", () => {
    expect(marked("a {x} b")).toEqual([]);
  });
});

describe("findMarkupRanges text layout", () => {
  it("gives nothing for plain prose and for empty text", () => {
    expect(marked("Click the button.")).toEqual([]);
    expect(marked("")).toEqual([]);
  });

  it("handles CRLF line breaks without the carriage return", () => {
    expect(marked("[x](a.md\r\nnext {{ b\r\n[r]: c/d\r\nend")).toEqual([
      "](a.md",
      "{{ b",
      "c/d",
    ]);
  });

  it("gives sorted ranges that never overlap", () => {
    const text =
      "[a](https://x/y) <b>c</b> {{< n >}} https://z.example\n[r]: q\n";
    const ranges = findMarkupRanges(text);
    for (let i = 1; i < ranges.length; i += 1) {
      expect(ranges[i]?.start ?? 0).toBeGreaterThanOrEqual(
        ranges[i - 1]?.end ?? 0,
      );
    }
    expect(ranges.length).toBe(6);
  });

  it("keeps an address inside a link target as part of the target", () => {
    expect(marked("[a](https://x.example/a) b")).toEqual([
      "](https://x.example/a)",
    ]);
  });
});

describe("isInMarkup", () => {
  it("is true inside a range, false at its end and before it", () => {
    const text = "ab [c](d) ef";
    const ranges = findMarkupRanges(text);
    expect(isInMarkup(ranges, text.indexOf("](") - 1)).toBe(false);
    expect(isInMarkup(ranges, text.indexOf("](") + 2)).toBe(true);
    expect(isInMarkup(ranges, text.indexOf(")") + 1)).toBe(false);
  });
});
