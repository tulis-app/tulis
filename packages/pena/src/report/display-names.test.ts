import { describe, expect, it } from "vitest";
import {
  CATEGORY_ORDER,
  categoryOf,
  categoryTitle,
  dimensionLabel,
  isHeadingPlaceholder,
  plainDimensionLabel,
  plainValueLabel,
  sectionLabel,
  valueLabel,
} from "./display-names.js";

describe("categories", () => {
  it("maps dimension prefixes to categories", () => {
    expect(categoryOf("term.sign-in")).toBe("terminology");
    expect(categoryOf("term.sign-in.verb")).toBe("terminology");
    expect(categoryOf("phrasing.purpose-clause")).toBe("phrasing");
    expect(categoryOf("heading.case.h1")).toBe("headings");
    expect(categoryOf("procedure.numbering")).toBe("procedures");
    expect(categoryOf("admonition.syntax")).toBe("notes");
    expect(categoryOf("code.lang-name.shell")).toBe("code");
    expect(categoryOf("ui.format")).toBe("ui");
    expect(categoryOf("shape.intro")).toBe("shape");
    expect(categoryOf("mystery.thing")).toBe("other");
    expect(categoryOf("term")).toBe("other");
  });

  it("lists categories in report order with titles", () => {
    expect(CATEGORY_ORDER.map(categoryTitle)).toEqual([
      "Terminology",
      "Phrasing",
      "Headings",
      "Procedures",
      "Notes and warnings",
      "Code blocks",
      "UI labels",
      "Page shape",
      "Other",
    ]);
  });
});

describe("dimensionLabel", () => {
  it("names known dimensions", () => {
    expect(dimensionLabel("heading.case.h1")).toBe("Page title case");
    expect(dimensionLabel("shape.heading-skip")).toBe("Heading level jumps");
  });

  it("labels term groups and roles", () => {
    expect(dimensionLabel("term.sign-in")).toBe("Sign in");
    expect(dimensionLabel("term.sign-in.verb")).toBe("Sign in (verb)");
    expect(dimensionLabel("term.sign-in.noun")).toBe("Sign in (noun)");
    expect(dimensionLabel("term.howto.before-noun")).toBe(
      "Howto (before a noun)",
    );
    expect(dimensionLabel("term.read-only.elsewhere")).toBe(
      "Read only (elsewhere)",
    );
  });

  it("labels code language groups", () => {
    expect(dimensionLabel("code.lang-name.shell")).toBe(
      "Language name for `shell`",
    );
  });

  it("escapes unknown dimensions and group names", () => {
    expect(dimensionLabel("x.<b>")).toBe("x.\\<b\\>");
    expect(dimensionLabel("term.a|b")).toBe("A\\|b");
    expect(dimensionLabel("code.lang-name.a|b")).toBe(
      "Language name for `a\\|b`",
    );
    expect(dimensionLabel("__proto__")).toBe("\\_\\_proto\\_\\_");
  });
});

describe("valueLabel", () => {
  it("names known values", () => {
    expect(valueLabel("heading.case.h1", "title")).toBe("Title case");
    expect(valueLabel("procedure.numbering", "all-ones")).toBe(
      "All ones (`1. 1. 1.`)",
    );
    expect(valueLabel("admonition.syntax", "github-alert")).toBe(
      "GitHub alert (`> [!NOTE]`)",
    );
    expect(valueLabel("code.fence", "backticks")).toBe(
      "Backticks (```` ``` ````)",
    );
    expect(valueLabel("ui.format", "hugo-shortcode")).toBe("Hugo ui shortcode");
  });

  it("escapes values of term dimensions", () => {
    expect(valueLabel("term.sign-in", "log in")).toBe("log in");
    expect(valueLabel("term.sign-in.verb", "[x](y)")).toBe("\\[x\\]\\(y\\)");
  });

  it("shows language names in code style", () => {
    expect(valueLabel("code.lang-name.shell", "none")).toBe("`none`");
    expect(valueLabel("code.lang-name.shell", "<script>")).toBe("`<script>`");
    expect(valueLabel("code.lang-name.shell", "a|b`")).toBe("`` a\\|b` ``");
  });

  it("shows the repo's marker for note syntaxes, in a code span", () => {
    expect(valueLabel("admonition.syntax", "github-alert", "> [!note]")).toBe(
      "GitHub alert (`> [!note]`)",
    );
    expect(
      valueLabel("admonition.syntax", "hugo-shortcode", "{{% note %}}"),
    ).toBe("Hugo shortcode (`{{% note %}}`)");
    expect(valueLabel("admonition.syntax", "directive", ":::note")).toBe(
      "Directive (`:::note`)",
    );
    expect(valueLabel("admonition.syntax", "directive")).toBe(
      "Directive (`:::note`)",
    );
    expect(valueLabel("admonition.syntax", "paragraph-label", ":::x")).toBe(
      "Paragraph label (`**Note:**`)",
    );
    expect(valueLabel("heading.case.h1", "title", "> [!note]")).toBe(
      "Title case",
    );
  });

  it("shows an unknown value of a known dimension, escaped", () => {
    expect(valueLabel("heading.case.h1", "ALL|CAPS")).toBe("ALL\\|CAPS");
  });

  it("is safe with prototype names", () => {
    expect(valueLabel("__proto__", "constructor")).toBe("constructor");
    expect(valueLabel("heading.case.h1", "__proto__")).toBe(
      "\\_\\_proto\\_\\_",
    );
    expect(valueLabel("constructor", "toString")).toBe("toString");
  });
});

describe("sectionLabel", () => {
  it("escapes the display name", () => {
    expect(sectionLabel("Troubleshooting")).toBe("Troubleshooting");
    expect(sectionLabel("A|b")).toBe("A\\|b");
    expect(sectionLabel("GitLab runner")).toBe("GitLab runner");
    expect(sectionLabel("__proto__")).toBe("\\_\\_proto\\_\\_");
    expect(sectionLabel("feature_gate")).toBe("feature_gate");
    expect(sectionLabel("")).toBe("");
  });

  it("shows an unknown Hugo heading key in a code span", () => {
    expect(sectionLabel('{{% heading "odd-key" %}}')).toBe(
      '`{{% heading "odd-key" %}}`',
    );
    expect(sectionLabel('{{% heading "a|b" %}}')).toBe(
      '`{{% heading "a|b" %}}`',
    );
  });

  it("only treats the exact placeholder form as one", () => {
    expect(isHeadingPlaceholder('{{% heading "k" %}}')).toBe(true);
    expect(isHeadingPlaceholder('{{% heading "" %}}')).toBe(true);
    expect(isHeadingPlaceholder('{{% heading "k"')).toBe(false);
    expect(isHeadingPlaceholder('{{< heading "k" >}}')).toBe(false);
    expect(isHeadingPlaceholder('x {{% heading "k" %}}')).toBe(false);
    expect(isHeadingPlaceholder('{{% heading " %}}')).toBe(false);
    expect(sectionLabel('x {{% heading "k" %}}')).toBe('x {{% heading "k" %}}');
  });
});

describe("plain labels", () => {
  it("names dimensions without Markdown", () => {
    expect(plainDimensionLabel("heading.case.h2plus")).toBe(
      "Lower heading case",
    );
    expect(plainDimensionLabel("procedure.step-end-punct")).toBe(
      "Step end punctuation",
    );
    expect(plainDimensionLabel("code.lang-name.js")).toBe(
      "Language name for js",
    );
    expect(plainDimensionLabel("term.sign-in")).toBe("Sign in");
    expect(plainDimensionLabel("term.sign-in.verb")).toBe("Sign in (verb)");
    expect(plainDimensionLabel("term.set-up.noun")).toBe("Set up (noun)");
    expect(plainDimensionLabel("term.how-to.before-noun")).toBe(
      "How to (before a noun)",
    );
    expect(plainDimensionLabel("term.how-to.elsewhere")).toBe(
      "How to (elsewhere)",
    );
    expect(plainDimensionLabel("mystery.a_b")).toBe("mystery.a_b");
  });

  it("uses the same words as the Markdown label for known dimensions", () => {
    for (const dimension of [
      "heading.case.h1",
      "procedure.numbering",
      "code.fence",
      "phrasing.purpose-clause",
      "term.log-in",
    ]) {
      expect(plainDimensionLabel(dimension)).toBe(dimensionLabel(dimension));
    }
  });

  it("names style values, with the example in plain parentheses", () => {
    expect(plainValueLabel("procedure.numbering", "sequential")).toEqual({
      text: "Sequential (1. 2. 3.)",
      quoted: false,
    });
    expect(plainValueLabel("heading.case.h1", "title")).toEqual({
      text: "Title case",
      quoted: false,
    });
    expect(plainValueLabel("code.fence", "backticks")).toEqual({
      text: "Backticks (```)",
      quoted: false,
    });
    expect(plainValueLabel("admonition.syntax", "directive")).toEqual({
      text: "Directive (:::note)",
      quoted: false,
    });
    expect(plainValueLabel("ui.format", "plain")).toEqual({
      text: "Plain text",
      quoted: false,
    });
  });

  it("quotes terms, language names and unknown values", () => {
    expect(plainValueLabel("term.sign-in", "log in")).toEqual({
      text: "log in",
      quoted: true,
    });
    expect(plainValueLabel("term.sign-in.verb", "Log in")).toEqual({
      text: "Log in",
      quoted: true,
    });
    expect(plainValueLabel("code.lang-name.shell", "bash")).toEqual({
      text: "bash",
      quoted: true,
    });
    // A value that would be a style name elsewhere is still the docs' own word here.
    expect(plainValueLabel("code.lang-name.shell", "plain")).toEqual({
      text: "plain",
      quoted: true,
    });
    expect(plainValueLabel("heading.case.h1", "weird")).toEqual({
      text: "weird",
      quoted: true,
    });
    expect(plainValueLabel("mystery.thing", "x")).toEqual({
      text: "x",
      quoted: true,
    });
    expect(plainValueLabel("heading.case.h1", "constructor")).toEqual({
      text: "constructor",
      quoted: true,
    });
  });
});
