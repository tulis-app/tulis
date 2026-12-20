import { describe, expect, it } from "vitest";
import type { VariantGroup } from "../config/variants-types.js";
import { createBuiltInExtractors } from "../extract/built-in-extractors.js";
import { createExtractorRegistry } from "../extract/registry.js";
import { runExtractors } from "../extract/run-extractors.js";
import { countWordCase } from "../headings/proper-nouns.js";
import { prepareDoc } from "../prepare/prepare-doc.js";
import { createTemplateTerms } from "../templates/build-templates.js";
import { analyseDoc } from "./analyse-doc.js";
import { parseDocAnalysis } from "./analysis-entry.js";
import { MAX_TITLE_HEADING_KEYS } from "./doc-analysis.js";
import { isStillTitle, settleHeadingCase } from "./settle-heading-case.js";

const groups: VariantGroup[] = [
  {
    id: "sign-in",
    kind: "synonym",
    variants: ["sign in", "log in"],
    source: "team",
  },
];
const registry = createExtractorRegistry(createBuiltInExtractors({ groups }));
const templateTerms = createTemplateTerms(groups);

function analysed(text: string, syntax: "markdown" | "mdx" = "markdown") {
  const result = analyseDoc(text, syntax, { registry, templateTerms });
  if (result.kind !== "analysed") throw new Error("not analysed");
  return result;
}

function titleKeysOf(result: ReturnType<typeof analysed>, line: number) {
  const found = result.titleHeadings.find(
    (heading) => result.observations[heading.observation]?.line === line,
  );
  return found?.keys;
}

const DOC =
  "---\ntitle: Working With Secrets\nlayout: doc\n---\n\n" +
  "# Working With Secrets\n\nPlease log in to the Console. Use the Console.\n\n" +
  "## Deploy the Cloud Server\n\n## Install the agent\n\n## Setup Tools\n";

describe("analyseDoc", () => {
  it("has the observations of runExtractors on prepareDoc", () => {
    for (const syntax of ["markdown", "mdx"] as const) {
      const doc = prepareDoc(DOC, syntax);
      if (doc.kind !== "prepared") throw new Error("not prepared");
      const expected = runExtractors(registry, doc);
      const result = analysed(DOC, syntax);
      expect(result.syntax).toBe(syntax);
      expect(result.observations).toEqual(expected.observations);
      expect(result.problems).toEqual(expected.problems);
      expect(result.observations.length).toBeGreaterThan(3);
    }
  });

  it("points titleHeadings at title heading observations with their keys", () => {
    const result = analysed(DOC);
    const titles = result.observations
      .map((observation, index) => ({ observation, index }))
      .filter(
        ({ observation }) =>
          observation.dimension.startsWith("heading.case.") &&
          observation.value === "title",
      );
    expect(titles.length).toBe(3);
    expect(result.titleHeadings.map((heading) => heading.observation)).toEqual(
      titles.map(({ index }) => index),
    );
    // One heading with one key, one with two keys, one more with one key.
    expect(result.titleHeadings.map((heading) => heading.keys)).toEqual([
      ["secrets"],
      ["cloud", "server"],
      ["tools"],
    ]);
    // The sentence-case heading is not listed.
    expect(
      result.observations.some((o) => o.line === 12 && o.value === "sentence"),
    ).toBe(true);
    expect(titleKeysOf(result, 12)).toBeUndefined();
  });

  it("leaves out a heading with too many keys or a key too long", () => {
    const many = Array.from(
      { length: MAX_TITLE_HEADING_KEYS + 1 },
      (_, index) =>
        "W" +
        String.fromCharCode(97 + (index % 26)) +
        "y" +
        "x".repeat(Math.floor(index / 26)),
    );
    const atLimit = many.slice(0, MAX_TITLE_HEADING_KEYS);
    const long = "A" + "b".repeat(100);
    const text =
      "## Intro " +
      many.join(" ") +
      "\n\n" +
      "## Intro " +
      atLimit.join(" ") +
      "\n\n" +
      "## Intro " +
      long +
      "\n\n" +
      "## Intro " +
      "A" +
      "b".repeat(99) +
      "\n";
    const result = analysed(text);
    const titles = result.observations.filter(
      (observation) => observation.value === "title",
    );
    expect(titles.length).toBe(4);
    expect(result.titleHeadings.length).toBe(2);
    expect(result.titleHeadings[0]?.keys.length).toBe(MAX_TITLE_HEADING_KEYS);
    expect(result.titleHeadings[1]?.keys).toEqual(["a" + "b".repeat(99)]);
  });

  it("sorts keys and word counts in plain string order", () => {
    const eRing = String.fromCodePoint(0xc5);
    const eAcute = String.fromCodePoint(0xc9);
    const words = ["Zebra", eAcute + "mile", eRing + "ngstr", "Apple"];
    const text =
      "## Intro " +
      words.join(" ") +
      "\n\nWe saw " +
      words.join(" and ") +
      ".\n";
    const result = analysed(text);
    const sorted = [
      "apple",
      "zebra",
      eRing.toLowerCase() + "ngstr",
      eAcute.toLowerCase() + "mile",
    ];
    expect(result.titleHeadings[0]?.keys).toEqual(sorted);
    expect(result.wordCase.map((entry) => entry[0])).toEqual([
      sorted[0],
      "saw",
      ...sorted.slice(1),
    ]);
  });

  it("stores each key's most used written form, sorted by key", () => {
    const result = analysed(DOC);
    expect(result.wordForms).toContainEqual(["console", "Console", 2, 0, 0]);
    const keys = result.wordForms.map((entry) => entry[0]);
    expect(keys).toEqual([...keys].sort());
    const parsed = parseDocAnalysis(
      JSON.parse(JSON.stringify(result)) as unknown,
    );
    expect(parsed).toEqual(result);
  });

  it("stores forms of hyphenated words that the entry check accepts", () => {
    // Shapes that made every such entry unreadable before: capitalised
    // hyphenated words and marked ones, mid-sentence and at a start.
    const text =
      "# Notes\n\nWe run a Self-Managed site on Hyper-V. Use GitLab-CI and Self-Managed runners. " +
      "Self-Managed is common. SSH is used. The Role-Based rules apply.\n";
    const result = analysed(text);
    const byKey = new Map(result.wordForms.map((e) => [e[0], e] as const));
    expect(byKey.get("self-managed")?.[3]).toBe(0);
    expect(byKey.get("gitlab-ci")?.[3]).toBe(1);
    expect(byKey.get("ssh")?.[3]).toBe(1);
    const parsed = parseDocAnalysis(
      JSON.parse(JSON.stringify(result)) as unknown,
    );
    expect(parsed).toEqual(result);
  });

  it("stores word counts as sorted triples equal to countWordCase", () => {
    const result = analysed(DOC);
    const doc = prepareDoc(DOC, "markdown");
    if (doc.kind !== "prepared") throw new Error("not prepared");
    const expected = [...countWordCase(doc)]
      .map(([key, count]) => [key, count.upper, count.lower])
      .sort((a, b) => (String(a[0]) < String(b[0]) ? -1 : 1));
    expect(result.wordCase).toEqual(expected);
    expect(result.wordCase).toContainEqual(["console", 2, 0]);
  });

  it("stores frontmatter as pairs in source order", () => {
    expect(analysed(DOC).frontmatter).toEqual({
      format: "yaml",
      fields: [
        ["title", "Working With Secrets"],
        ["layout", "doc"],
      ],
    });
    expect(analysed("# Title\n\nText here.\n").frontmatter).toBeUndefined();
  });

  it("gives a SkippedAnalysis like the preparer for skipped docs", () => {
    const cases: [string, "markdown" | "mdx"][] = [
      ["Text.\n\n<div>\n\nMore.\n", "mdx"],
      ["---\nlang: ja\n---\n\nText.\n", "markdown"],
    ];
    for (const [text, syntax] of cases) {
      const prepared = prepareDoc(text, syntax);
      if (prepared.kind !== "skipped") throw new Error("not skipped");
      expect(analyseDoc(text, syntax, { registry, templateTerms })).toEqual({
        kind: "skipped",
        syntax,
        reason: prepared.reason,
        message: prepared.message,
        line: prepared.line,
        column: prepared.column,
      });
    }
  });

  it("stores only what the entry check accepts", () => {
    const longKey = "k".repeat(1001);
    const text =
      `---\ntitle: Setup\n${longKey}: value\nlayout: doc\n---\n\n` +
      "# Setup\n\nPlease log in.\n";
    const result = analysed(text);
    expect(result.frontmatter?.fields).toEqual([
      ["title", "Setup"],
      ["layout", "doc"],
    ]);
    const docs: [string, "markdown" | "mdx"][] = [
      [text, "markdown"],
      [DOC, "markdown"],
      [DOC, "mdx"],
      ["Text.\n\n<div>\n\nMore.\n", "mdx"],
      ["---\nlang: ja\n---\n\nText.\n", "markdown"],
    ];
    for (const [source, syntax] of docs) {
      const analysis = analyseDoc(source, syntax, { registry, templateTerms });
      const stored = JSON.parse(JSON.stringify(analysis)) as unknown;
      expect(parseDocAnalysis(stored)).toEqual(analysis);
    }
  });

  it("writes only entries the reader accepts, for odd words", () => {
    const pieces = [
      "GitLab",
      "gitlab",
      "Git",
      "SSH",
      "ssh",
      "Self-Managed",
      "Hyper-V",
      "X-",
      "-A",
      "A-B-C",
      "a-B",
      "A-b-C",
      "x-Y",
      "iOS",
      "OAuth",
      "eBPF",
      "I",
      "A",
      "a",
      "and",
      "AND",
      "And",
      "Kubernetes's",
      "SSH's",
      "Docker's's",
      "O'Brien",
      "McDonald's",
      "1st",
      "A1",
      "a1B",
      "3D",
      "x2",
      "ab-CD-ef",
      "caf" + String.fromCodePoint(0xc9) + "-Ab",
      String.fromCodePoint(0xc9) + "COLE-Ab",
      "E" + String.fromCodePoint(0x301) + "cole",
      "Gro" + String.fromCodePoint(0xdf) + "e",
      "I" + String.fromCodePoint(0x307) + "stanbul",
      "a" + String.fromCodePoint(0x7) + "B",
      "x" + String.fromCodePoint(0x200b) + "Y",
      "z" + String.fromCodePoint(0x1d400) + "Q",
      "Q" + "q".repeat(120),
      "A-" + "b".repeat(110),
      "'S",
      "\u2019s",
      "A'S",
    ];
    // A fixed linear congruential generator, so the docs are the same each run.
    let seed = 12345;
    const next = (n: number): number => {
      seed = (seed * 1103515245 + 12345) % 2147483648;
      return seed % n;
    };
    let withForms = 0;
    for (let round = 0; round < 150; round += 1) {
      const paragraphs: string[] = [];
      for (let p = 0; p < 3; p += 1) {
        const words: string[] = [];
        for (let w = 0; w < 12; w += 1) {
          words.push(pieces[next(pieces.length)] ?? "x");
        }
        paragraphs.push(words.join(" ") + (next(2) === 0 ? "." : ""));
      }
      const analysis = analyseDoc(paragraphs.join("\n\n") + "\n", "markdown", {
        registry,
        templateTerms,
      });
      if (analysis.kind === "analysed" && analysis.wordForms.length > 0) {
        withForms += 1;
      }
      const stored = JSON.parse(JSON.stringify(analysis)) as unknown;
      expect(parseDocAnalysis(stored), paragraphs.join(" / ")).toEqual(
        analysis,
      );
    }
    // Not vacuous: most docs have forms.
    expect(withForms).toBeGreaterThan(100);
  });
});

describe("analyseDoc with ignore comments that name checks", () => {
  function dimensions(result: ReturnType<typeof analysed>): string[] {
    return result.observations.map((observation) => observation.dimension);
  }

  const TITLE_H2 = "## Deploy The Cloud Server.";

  it("drops only the named check of the next block, and its titleHeadings entry", () => {
    const plain = analysed("# Guide\n\n" + TITLE_H2 + "\n");
    const ignored = analysed(
      "# Guide\n\n<!-- tulis-ignore heading.case.h2plus -->\n" +
        TITLE_H2 +
        "\n",
    );
    expect(dimensions(plain)).toContain("heading.case.h2plus");
    expect(dimensions(plain)).toContain("heading.end-punct");
    expect(plain.titleHeadings).toHaveLength(1);
    expect(dimensions(ignored)).not.toContain("heading.case.h2plus");
    const count = (r: ReturnType<typeof analysed>) =>
      dimensions(r).filter((name) => name === "heading.end-punct").length;
    expect(count(ignored)).toBe(count(plain));
    expect(ignored.titleHeadings).toEqual([]);
    expect(ignored.observations).toHaveLength(plain.observations.length - 1);
  });

  it("leaves the heading alone when the comment names another check", () => {
    const plain = analysed("# Guide\n\n" + TITLE_H2 + "\n");
    const other = analysed(
      "# Guide\n\n<!-- tulis-ignore heading.end-punct -->\n" + TITLE_H2 + "\n",
    );
    expect(dimensions(other)).toContain("heading.case.h2plus");
    const count = (r: ReturnType<typeof analysed>) =>
      dimensions(r).filter((name) => name === "heading.end-punct").length;
    expect(count(other)).toBe(count(plain) - 1);
    expect(other.titleHeadings).toEqual(plain.titleHeadings);
  });

  it("does not match by prefix", () => {
    const result = analysed(
      "# Guide\n\n<!-- tulis-ignore heading.case -->\n" + TITLE_H2 + "\n",
    );
    expect(dimensions(result)).toContain("heading.case.h2plus");
  });

  const CODE = ["```\none\n```", "```\ntwo\n```", "```js\nthree\n```"].join(
    "\n\n",
  );

  function langTags(result: ReturnType<typeof analysed>): number {
    return dimensions(result).filter((name) => name === "code.lang-tag").length;
  }

  it("drops a start/end range for the named check only", () => {
    const plain = analysed("# Guide\n\nText here.\n\n" + CODE + "\n");
    const text =
      "# Guide\n\nText here.\n\n" +
      "<!-- tulis-ignore-start code.lang-tag -->\n\n" +
      "```\none\n```\n\n```\ntwo\n```\n\n" +
      "<!-- tulis-ignore-end -->\n\n```js\nthree\n```\n";
    const result = analysed(text);
    expect(langTags(plain)).toBe(3);
    expect(langTags(result)).toBe(1);
    expect(result.observations).toHaveLength(plain.observations.length - 2);
  });

  it("does the same in mdx with {/* */} comments", () => {
    const text =
      "# Guide\n\nText here.\n\n" +
      "{/* tulis-ignore-start code.lang-tag: legacy */}\n\n" +
      "```\none\n```\n\n```\ntwo\n```\n\n" +
      "{/* tulis-ignore-end */}\n\n```js\nthree\n```\n";
    const result = analysed(text, "mdx");
    expect(langTags(result)).toBe(1);
    const single = analysed(
      "# Guide\n\n{/* tulis-ignore heading.case.h2plus */}\n" + TITLE_H2 + "\n",
      "mdx",
    );
    expect(dimensions(single)).not.toContain("heading.case.h2plus");
    expect(dimensions(single)).toContain("heading.end-punct");
  });

  it("keeps titleHeadings pointing at the right observations after a drop", () => {
    const text =
      "# Working With Secrets\n\n" +
      "<!-- tulis-ignore heading.case.h2plus -->\n## Deploy The Cloud Server\n\n" +
      "## Setup Tools Now\n";
    const result = analysed(text);
    expect(result.titleHeadings.length).toBeGreaterThan(0);
    for (const heading of result.titleHeadings) {
      const observation = result.observations[heading.observation];
      expect(observation?.dimension).toMatch(/^heading\.case\./);
      expect(observation?.value).toBe("title");
    }
    const h2 = result.titleHeadings.find(
      (heading) =>
        result.observations[heading.observation]?.dimension ===
        "heading.case.h2plus",
    );
    expect(h2?.keys).toEqual(titleKeysOf(result, 6));
    expect(titleKeysOf(result, 4)).toBeUndefined();
  });

  it("holds the doc's templates, and a skipped doc has none", () => {
    const result = analysed(
      "# Setup\n\nTo begin, log in to the portal.\n\nSecond paragraph here today.\n",
    );
    expect(result.templates.map((template) => template[0])).toEqual([
      "To begin, {SIGN_IN} to the portal.",
      "Second paragraph here today.",
    ]);
    const skipped = analyseDoc("<div", "mdx", { registry, templateTerms });
    expect(skipped.kind).toBe("skipped");
    expect("templates" in skipped).toBe(false);
  });

  it("stores templates the entry check reads back equal, for odd text", () => {
    const long = Array.from({ length: 83 }, () => "abcde").join(" ") + " a.";
    const emoji = String.fromCodePoint(0x1f600);
    const tab = "\t";
    const nbsp = String.fromCodePoint(0xa0);
    const control = String.fromCodePoint(0x1);
    const text =
      "# Odd\n\n" +
      `Press the Start button ${emoji} and Wait for Acme${tab}Cloud to load.\n\n` +
      `Open${nbsp}the${nbsp}Settings page and then log in here.\n\n` +
      "\u0645\u0631\u062d\u0628\u0627 Please log in to Acme before you begin.\n\n" +
      `Check the Odd${control}Name field before you continue today.\n\n` +
      long +
      "\n";
    const analysis = analyseDoc(text, "markdown", { registry, templateTerms });
    if (analysis.kind !== "analysed") throw new Error("not analysed");
    expect(analysis.templates.length).toBeGreaterThanOrEqual(4);
    expect(analysis.templates.some((t) => t[0].length === 500)).toBe(true);
    expect(analysis.templates.some((t) => t[2].length > 0)).toBe(true);
    const stored = JSON.parse(JSON.stringify(analysis)) as unknown;
    expect(parseDocAnalysis(stored)).toEqual(analysis);
  });
});

describe("analyseDoc heading names", () => {
  const TEXT =
    "## Upgrade with Docker Engine\n\nUse Docker Engine. Start Docker Engine.\n";

  it("stores only the words that are not names on the page", () => {
    // Docker and Engine are page names; nothing decides, so no title heading.
    const result = analysed(TEXT);
    expect(result.observations.some((o) => o.value === "title")).toBe(false);
    expect(result.titleHeadings).toEqual([]);
  });

  it("keeps the other deciding words, so settling can drop the heading", () => {
    const text =
      "## Upgrade Docker Engine Tools\n\nUse Docker Engine. Start Docker Engine.\n";
    const result = analysed(text);
    expect(result.titleHeadings.map((heading) => heading.keys)).toEqual([
      ["tools"],
    ]);
    expect(isStillTitle(["tools"], new Set())).toBe(true);
    expect(settleHeadingCase(result, new Set()).length).toBe(
      result.observations.length,
    );
    expect(settleHeadingCase(result, new Set(["tools"])).length).toBe(
      result.observations.length - 1,
    );
  });

  it("leaves out the words an acronym spells out", () => {
    const result = analysed("## Role Based Access Control (RBAC) Tools\n");
    expect(result.titleHeadings.map((heading) => heading.keys)).toEqual([
      ["tools"],
    ]);
  });
});
