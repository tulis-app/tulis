import { describe, expect, it } from "vitest";
import { createProductNameMatcher } from "../markdown/product-names.js";
import { prepareDoc, type PreparedDoc } from "./prepare-doc.js";
import { preparedDoc } from "../test-support/prepared-doc.js";

function sentenceTexts(doc: PreparedDoc): string[][] {
  return doc.blocks.map((block) => block.sentences.map((s) => s.text));
}

const bom = String.fromCodePoint(0xfeff);

describe("blocks and sentences", () => {
  it("prepares a plain doc with positions across a hard wrap", () => {
    const doc = preparedDoc(
      "First one here. Second sentence\nwraps here.\n\nThird.\n",
    );
    expect(sentenceTexts(doc)).toEqual([
      ["First one here.", "Second sentence\nwraps here."],
      ["Third."],
    ]);
    const [first, second] = doc.blocks[0]?.sentences ?? [];
    expect(first?.start).toEqual({ line: 1, column: 1 });
    expect(first?.end).toEqual({ line: 1, column: 16 });
    expect(second?.start).toEqual({ line: 1, column: 17 });
    expect(second?.end).toEqual({ line: 2, column: 12 });
    expect(second?.tokens.map((t) => t.text)).toEqual([
      "Second",
      "sentence",
      "wraps",
      "here",
      ".",
    ]);
    expect(doc.blocks[1]?.sentences[0]?.start).toEqual({ line: 4, column: 1 });
  });

  it("makes a heading one sentence", () => {
    const doc = preparedDoc("## Set up the tool. Then go\n");
    expect(doc.blocks).toHaveLength(1);
    expect(doc.blocks[0]?.kind).toBe("heading");
    expect(doc.blocks[0]?.sentences).toHaveLength(1);
  });

  it("makes each table cell its own block", () => {
    const doc = preparedDoc("| A | B |\n| - | - |\n| c | d |\n");
    expect(doc.blocks.map((b) => b.kind)).toEqual([
      "tableCell",
      "tableCell",
      "tableCell",
      "tableCell",
    ]);
    expect(sentenceTexts(doc)).toEqual([["A"], ["B"], ["c"], ["d"]]);
  });

  it("masks product names", () => {
    const productNames = createProductNameMatcher(["Acme Cloud"]);
    const doc = preparedDoc("Open Acme Cloud now.\n", "markdown", {
      productNames,
    });
    expect(doc.blocks[0]?.sentences[0]?.text).toBe("Open {PRODUCT} now.");
  });

  it("gives the same blocks and lines for a BOM and CRLF input", () => {
    const lf = preparedDoc("One here.\n\nTwo wraps\nhere.\n");
    const crlf = preparedDoc(bom + "One here.\r\n\r\nTwo wraps\r\nhere.\r\n");
    expect(
      sentenceTexts(crlf).map((s) => s.map((t) => t.replace("\r", ""))),
    ).toEqual(sentenceTexts(lf));
    expect(crlf.parsed.hasBom).toBe(true);
    expect(crlf.blocks.map((b) => b.sentences[0]?.start.line)).toEqual([1, 3]);
    expect(crlf.blocks[1]?.sentences[0]?.end.line).toBe(4);
  });
});

describe("ignore comments", () => {
  it("drops the block after an every-check next comment", () => {
    const doc = preparedDoc(
      "Keep one.\n\n<!-- tulis-ignore -->\nDrop this.\n\nKeep two.\n",
    );
    expect(sentenceTexts(doc)).toEqual([["Keep one."], ["Keep two."]]);
  });

  it("drops what is between start and end comments", () => {
    const doc = preparedDoc(
      "Keep one.\n\n<!-- tulis-ignore-start -->\n\nDrop a.\n\nDrop b.\n\n<!-- tulis-ignore-end -->\n\nKeep two.\n",
    );
    expect(sentenceTexts(doc)).toEqual([["Keep one."], ["Keep two."]]);
  });

  it("drops text inside a long range even after a short range nested in it", () => {
    const doc = preparedDoc(
      "<!-- tulis-ignore-start -->\n\nDrop a.\n\n<!-- tulis-ignore -->\nDrop b.\n\nDrop c.\n\n<!-- tulis-ignore-end -->\n\nKeep.\n",
    );
    expect(sentenceTexts(doc)).toEqual([["Keep."]]);
  });

  it("keeps text under a check-ID ignore and passes it through", () => {
    const doc = preparedDoc(
      "<!-- tulis-ignore term.sign-in -->\nSign in here.\n",
    );
    expect(sentenceTexts(doc)).toEqual([["Sign in here."]]);
    expect(doc.checkIgnores).toHaveLength(1);
    expect(doc.checkIgnores[0]?.checks).toEqual(["term.sign-in"]);
  });

  it("reports ignore warnings and frontmatter warnings with their source", () => {
    const doc = preparedDoc(
      "---\ntitle: A\ntitle: B\n---\n\n<!-- tulis-ignore-end -->\n\nText.\n",
    );
    expect(doc.warnings.map((w) => w.from)).toEqual(["frontmatter", "ignore"]);
    expect(doc.warnings[0]).toMatchObject({ code: "invalid-yaml" });
    expect(doc.warnings[1]).toMatchObject({
      code: "stray-end",
      line: 6,
      column: 1,
    });
    expect(doc.moreWarnings).toBe(0);
  });
});

describe("title", () => {
  it("takes the first H1", () => {
    const doc = preparedDoc("Intro.\n\n# Main  title\n\n# Other\n");
    expect(doc.title).toEqual({ from: "h1", text: "Main  title", line: 3 });
  });

  it("trims the H1 text like the frontmatter title", () => {
    const doc = preparedDoc("#   Spaced   \n");
    expect(doc.title).toMatchObject({ from: "h1", text: "Spaced" });
  });

  it("takes the title from frontmatter when there is no H1", () => {
    const doc = preparedDoc("---\ntitle:  From front \n---\n\n## Sub\n");
    expect(doc.title).toMatchObject({
      from: "frontmatter",
      text: "From front",
      line: 1,
    });
  });

  it("prefers the H1 over frontmatter", () => {
    const doc = preparedDoc("---\ntitle: Front\n---\n\n# Heading\n");
    expect(doc.title).toMatchObject({ from: "h1", text: "Heading", line: 5 });
  });

  it("has no title when there is neither", () => {
    expect(preparedDoc("Just text.\n").title).toBeUndefined();
  });

  it("works with TOML frontmatter", () => {
    const doc = preparedDoc('+++\ntitle = "Toml title"\n+++\n\nText.\n');
    expect(doc.title).toMatchObject({
      from: "frontmatter",
      text: "Toml title",
      line: 1,
    });
  });

  it("finds an H1 even when its text is ignored", () => {
    const doc = preparedDoc("<!-- tulis-ignore -->\n# Hidden\n\nText.\n");
    expect(doc.title).toMatchObject({ from: "h1", text: "Hidden" });
    expect(sentenceTexts(doc)).toEqual([["Text."]]);
  });
});

describe("skipping", () => {
  it("skips a non-English doc", () => {
    const result = prepareDoc("---\nlang: ja\n---\n\nText.\n", "markdown");
    expect(result).toMatchObject({ kind: "skipped", reason: "non-english" });
  });

  it("does not skip lang: en", () => {
    expect(preparedDoc("---\nlang: en\n---\n\nText.\n").blocks).toHaveLength(1);
  });

  it("skips an MDX doc that does not parse", () => {
    const result = prepareDoc("Text.\n\n<div>\n\nMore.\n", "mdx");
    expect(result.kind).toBe("skipped");
    if (result.kind === "skipped") {
      expect(result.reason).toBe("invalid-mdx");
      expect(result.syntax).toBe("mdx");
      expect(result.message).toEqual(expect.any(String));
      expect(result.line).toEqual(expect.any(Number));
    }
  });
});

describe("MDX", () => {
  it("keeps prose outside JSX components and drops what is inside", () => {
    const doc = preparedDoc(
      "Before text.\n\n<Tabs>\n  <Tab>\n\n  Inside prose.\n\n  </Tab>\n</Tabs>\n\nAfter text.\n",
      "mdx",
    );
    expect(sentenceTexts(doc)).toEqual([["Before text."], ["After text."]]);
  });
});

describe("plain data", () => {
  it("survives structuredClone unchanged", () => {
    const doc = preparedDoc(
      "---\ntitle: T\n---\n\n# Head\n\nSome `code` text. More here.\n\n| a | b |\n| - | - |\n| c | d |\n\n<!-- tulis-ignore term.sign-in -->\nSign in.\n",
    );
    expect(structuredClone(doc)).toEqual(doc);
  });
});

describe("heading IDs and titles", () => {
  it("drops a heading ID from the H1 title and the heading", () => {
    const doc = preparedDoc("# Install {#install}\n");
    expect(doc.title).toEqual({ from: "h1", text: "Install", line: 1 });
    expect(sentenceTexts(doc)).toEqual([["Install"]]);
  });
});

describe("frontmatter title", () => {
  function title(doc: PreparedDoc) {
    if (doc.title?.from !== "frontmatter") {
      throw new Error("expected a frontmatter title");
    }
    return doc.title;
  }

  it("has tokens and a range", () => {
    const text = "---\ntitle: Install the Agent\n---\n\nText.\n";
    const doc = preparedDoc(text);
    const found = title(doc);
    expect(found.line).toBe(1);
    expect(found.tokens.map((t) => t.text)).toEqual([
      "Install",
      "the",
      "Agent",
    ]);
    expect(found.masked.text).toBe("Install the Agent");
    expect(doc.parsed.source.slice(found.range.start, found.range.end)).toBe(
      "Install the Agent",
    );
    for (const token of found.tokens) {
      expect(found.text.slice(token.source.start, token.source.end)).toBe(
        token.text,
      );
    }
  });

  it("masks code and covers the raw text when not found literally", () => {
    const doc = preparedDoc('---\ntitle: "Use `kubectl` here"\n---\n');
    const found = title(doc);
    expect(found.text).toBe("Use `kubectl` here");
    expect(found.tokens.map((t) => t.text)).toEqual(["Use", "{CODE}", "here"]);
    expect(found.tokens[1]?.placeholder).toBe("CODE");
    expect(
      found.text.slice(
        found.tokens[1]?.source.start,
        found.tokens[1]?.source.end,
      ),
    ).toBe("`kubectl`");
    expect(doc.parsed.source.slice(found.range.start, found.range.end)).toBe(
      "Use `kubectl` here",
    );
  });

  it("covers the whole line when the text is not found literally", () => {
    const doc = preparedDoc("---\ntitle: 'It''s here'\n---\n");
    const found = title(doc);
    expect(found.text).toBe("It's here");
    expect(doc.parsed.source.slice(found.range.start, found.range.end)).toBe(
      "title: 'It''s here'",
    );
  });

  it("masks product names", () => {
    const doc = preparedDoc(
      "---\ntitle: Install Acme Cloud now\n---\n",
      "markdown",
      {
        productNames: createProductNameMatcher(["Acme Cloud"]),
      },
    );
    const found = title(doc);
    expect(found.tokens.map((t) => t.text)).toEqual([
      "Install",
      "{PRODUCT}",
      "now",
    ]);
    expect(found.masked.placeholders).toHaveLength(1);
    expect(
      found.text.slice(
        found.tokens[1]?.source.start,
        found.tokens[1]?.source.end,
      ),
    ).toBe("Acme Cloud");
  });

  it("reads a block scalar title as one token list", () => {
    const doc = preparedDoc(
      "---\ntitle: |\n  First line\n  second line\n---\n",
    );
    const found = title(doc);
    expect(found.text).toBe("First line\nsecond line");
    expect(found.tokens.map((t) => t.text)).toEqual([
      "First",
      "line",
      "second",
      "line",
    ]);
    for (const token of found.tokens) {
      expect(found.text.slice(token.source.start, token.source.end)).toBe(
        token.text,
      );
    }
    expect(doc.parsed.source.slice(found.range.start, found.range.end)).toBe(
      "title: |",
    );
  });

  it("finds the title on its own line after other fields, with CRLF", () => {
    const doc = preparedDoc(
      "---\r\nweight: 1\r\ntitle: Hello there\r\n---\r\n",
    );
    const found = title(doc);
    expect(doc.parsed.source.slice(found.range.start, found.range.end)).toBe(
      "Hello there",
    );
  });

  it("ignores a nested title key above the real one", () => {
    const doc = preparedDoc(
      "---\nparams:\n  title: Nested\ntitle: Real one\n---\n",
    );
    const found = title(doc);
    expect(found.text).toBe("Real one");
    expect(doc.parsed.source.slice(found.range.start, found.range.end)).toBe(
      "Real one",
    );
  });

  it("reads a TOML title and drops a heading ID in it", () => {
    const doc = preparedDoc('+++\ntitle = "Toml title {#id}"\n+++\n');
    const found = title(doc);
    expect(found.tokens.map((t) => t.text)).toEqual(["Toml", "title"]);
    expect(doc.parsed.source.slice(found.range.start, found.range.end)).toBe(
      "Toml title {#id}",
    );
  });

  it("uses markdown parsing in an mdx doc", () => {
    const doc = preparedDoc("---\ntitle: Use {braces} here\n---\n", "mdx");
    expect(title(doc).tokens.map((t) => t.text)).toEqual([
      "Use",
      "{",
      "braces",
      "}",
      "here",
    ]);
  });

  it("collapses Unicode line separators in the title", () => {
    const sep = String.fromCodePoint(0x2028);
    const doc = preparedDoc('---\ntitle: "One' + sep + 'two"\n---\n');
    const found = title(doc);
    expect(found.tokens.map((t) => t.text)).toEqual(["One", "two"]);
    expect(found.text).toHaveLength(7);
  });

  it("stays plain data", () => {
    const doc = preparedDoc("---\ntitle: Plain `data`\n---\n");
    expect(structuredClone(doc.title)).toEqual(doc.title);
  });
});

describe("Hugo highlight code", () => {
  const yaml =
    'Before.\n\n{{< highlight yaml "linenos=false,hl_lines=2-5" >}}\n---\n# CAUTION: this is an example.\napiVersion: v1\n{{< /highlight >}}\n\nAfter.\n\n## Real heading\n';

  function headings(doc: PreparedDoc): string[] {
    return doc.blocks
      .filter((b) => b.kind === "heading")
      .flatMap((b) => b.sentences.map((s) => s.text));
  }

  it("drops blocks inside the pair and keeps the rest", () => {
    const doc = preparedDoc(yaml);
    expect(headings(doc)).toEqual(["Real heading"]);
    expect(JSON.stringify(sentenceTexts(doc))).not.toContain("CAUTION");
    expect(sentenceTexts(doc)).toEqual([
      ["Before."],
      ["After."],
      ["Real heading"],
    ]);
  });

  it("handles no spaces and percent delimiters", () => {
    for (const [open, close] of [
      ["{{<highlight yaml>}}", "{{</highlight>}}"],
      ["{{% highlight bash %}}", "{{% /highlight %}}"],
    ]) {
      const doc = preparedDoc(
        `${open ?? ""}\n# CAUTION\nrun it\n${close ?? ""}\n\n## Real heading\n`,
      );
      expect(sentenceTexts(doc)).toEqual([["Real heading"]]);
    }
  });

  it("drops nothing for an unclosed opening tag", () => {
    const doc = preparedDoc("{{< highlight yaml >}}\n\n# Kept\n\nText.\n");
    expect(headings(doc)).toEqual(["Kept"]);
  });

  it("leaves a mid-line mention alone", () => {
    const doc = preparedDoc(
      "Use {{< highlight >}} here.\n\n{{< /highlight >}}\n",
    );
    expect(JSON.stringify(sentenceTexts(doc))).toContain("Use");
  });

  it("does not take the title from a code block", () => {
    const doc = preparedDoc(
      "{{< highlight yaml >}}\n# CAUTION\n{{< /highlight >}}\n",
    );
    expect(doc.title).toBeUndefined();
    const real = preparedDoc(
      "{{< highlight yaml >}}\n# CAUTION\n{{< /highlight >}}\n\n# Real\n",
    );
    expect(real.title).toMatchObject({ from: "h1", text: "Real" });
  });

  it("is not applied to an mdx doc", () => {
    // MDX cannot parse a line starting with `{{<`, so a Hugo pair can never
    // reach the scan there; the syntax guard is checked by the mutation run.
    const doc = preparedDoc("# Title\n\nText.\n", "mdx");
    expect(doc.title).toMatchObject({ from: "h1", text: "Title" });
    expect(sentenceTexts(doc)).toEqual([["Title"], ["Text."]]);
  });
});

describe("ignoredRanges", () => {
  it("is empty for a doc without ignore comments", () => {
    expect(preparedDoc("# Title\n\nText.\n").ignoredRanges).toEqual([]);
  });

  it("holds the next range for a tulis-ignore comment", () => {
    const text = "<!-- tulis-ignore -->\n```bash\nls\n```\n\nText.\n";
    const doc = preparedDoc(text);
    expect(doc.ignoredRanges).toHaveLength(1);
    const range = doc.ignoredRanges[0];
    expect(range?.kind).toBe("next");
    expect(range?.checks).toEqual([]);
    const code = text.indexOf("```bash");
    const text2 = text.indexOf("Text.");
    expect(range?.start).toBeLessThanOrEqual(code);
    expect(range?.end).toBeGreaterThanOrEqual(code + "```bash\nls\n```".length);
    expect(range?.end).toBeLessThanOrEqual(text2);
  });

  it("holds the start and end range of a pair", () => {
    const text =
      "<!-- tulis-ignore-start -->\n\nA.\n\n<!-- tulis-ignore-end -->\n\nB.\n";
    const doc = preparedDoc(text);
    expect(doc.ignoredRanges).toHaveLength(1);
    expect(doc.ignoredRanges[0]?.kind).toBe("range");
    expect(doc.ignoredRanges[0]?.start).toBe(text.indexOf("\n"));
    expect(doc.ignoredRanges[0]?.end).toBeGreaterThan(text.indexOf("A."));
    expect(doc.ignoredRanges[0]?.end).toBeLessThanOrEqual(text.indexOf("B."));
  });

  it("keeps ranges that name check IDs in checkIgnores only", () => {
    const doc = preparedDoc("<!-- tulis-ignore term.sign-in -->\nSign in.\n");
    expect(doc.ignoredRanges).toEqual([]);
    expect(doc.checkIgnores).toHaveLength(1);
  });

  it("is sorted by start and survives structuredClone", () => {
    const doc = preparedDoc(
      "<!-- tulis-ignore -->\nA.\n\nKeep.\n\n<!-- tulis-ignore -->\nB.\n",
    );
    expect(doc.ignoredRanges).toHaveLength(2);
    const [first, second] = doc.ignoredRanges;
    expect(first?.start).toBeLessThan(second?.start ?? 0);
    expect(structuredClone(doc.ignoredRanges)).toEqual(doc.ignoredRanges);
  });
});
