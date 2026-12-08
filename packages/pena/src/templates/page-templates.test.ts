import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import type { VariantGroup } from "../config/variants-types.js";
import { syntaxForPath } from "../markdown/parse-markdown.js";
import { prepareDoc, type PreparedDoc } from "../prepare/prepare-doc.js";
import { buildTemplates, createTemplateTerms } from "./build-templates.js";
import { settleTemplate } from "./count-templates.js";
import { buildPageTemplates } from "./page-templates.js";

const logIn: VariantGroup = {
  id: "log-in",
  kind: "verb-noun",
  noun: "login",
  verb: "log in",
  source: "team",
};

const signIn: VariantGroup = {
  id: "sign-in",
  kind: "synonym",
  variants: ["sign in", "log in"],
  source: "team",
};

const PRODUCTS = new Set(["sap", "gitlab", "self-managed", "okta"]);

function prepared(text: string, syntax: "markdown" | "mdx" = "markdown") {
  const doc = prepareDoc(text, syntax);
  if (doc.kind !== "prepared") throw new Error("expected a prepared doc");
  return doc;
}

function page(text: string, groups: readonly VariantGroup[] = [logIn]) {
  const doc = prepared(text);
  return {
    doc,
    sentences: buildPageTemplates(doc, createTemplateTerms(groups), PRODUCTS),
  };
}

describe("buildPageTemplates", () => {
  it("builds the worked example with three slots", () => {
    const text = "login to the SAP portal to begin\n";
    const { sentences } = page(text);
    expect(sentences).toHaveLength(1);
    const sentence = sentences[0];
    expect(sentence?.text).toBe("{LOG_IN} to the {PRODUCT} portal to begin");
    expect(sentence?.line).toBe(1);
    expect(sentence?.range).toEqual({ start: 0, end: 32 });
    expect(sentence?.slots).toEqual([
      {
        placeholder: "{LOG_IN}",
        range: { start: 0, end: 5 },
        groupId: "log-in",
      },
      { placeholder: "{PRODUCT}", range: { start: 13, end: 16 } },
    ]);
  });

  it("gives one slot per placeholder in text order", () => {
    const text =
      "login to the SAP portal and run `kubectl` then click **Save** now\n";
    const { sentences } = page(text);
    const sentence = sentences[0];
    expect(sentence?.text).toBe(
      "{LOG_IN} to the {PRODUCT} portal and run {CODE} then click {UI} now",
    );
    expect(sentence?.slots.map((s) => s.placeholder)).toEqual([
      "{LOG_IN}",
      "{PRODUCT}",
      "{CODE}",
      "{UI}",
    ]);
  });

  it("keeps Markdown in the slot source slices", () => {
    const text = "Run `kubectl` and click **Save** to finish the job.\n";
    const { doc, sentences } = page(text, []);
    const slices = sentences[0]?.slots.map((s) =>
      doc.parsed.source.slice(s.range.start, s.range.end),
    );
    expect(slices).toEqual(["`kubectl`", "**Save**"]);
  });

  it("covers merged product words from the first start to the last end", () => {
    const text = "Open GitLab Self-Managed settings now please.\n";
    const { doc, sentences } = page(text, []);
    const sentence = sentences[0];
    expect(sentence?.text).toBe("Open {PRODUCT} settings now please.");
    const slot = sentence?.slots[0];
    expect(slot?.placeholder).toBe("{PRODUCT}");
    expect(doc.parsed.source.slice(slot?.range.start, slot?.range.end)).toBe(
      "GitLab Self-Managed",
    );
    expect(slot?.groupId).toBeUndefined();
  });

  it("gives separate slots for product words that are not next to each other", () => {
    const text = "Compare GitLab with Okta in the portal today.\n";
    const { doc, sentences } = page(text, []);
    const slices = sentences[0]?.slots.map((s) =>
      doc.parsed.source.slice(s.range.start, s.range.end),
    );
    expect(slices).toEqual(["GitLab", "Okta"]);
  });

  it("covers the whole text of an inflected group match", () => {
    const text = "You logged in to the portal today.\n";
    const { doc, sentences } = page(text);
    const slot = sentences[0]?.slots[0];
    expect(slot?.groupId).toBe("log-in");
    expect(doc.parsed.source.slice(slot?.range.start, slot?.range.end)).toBe(
      "logged in",
    );
  });

  it("uses the line and range of each sentence", () => {
    const text = "Intro sentence goes here.\n\nSecond one is here now.\n";
    const { doc, sentences } = page(text, []);
    expect(sentences.map((s) => s.line)).toEqual([1, 3]);
    expect(
      sentences.map((s) => doc.parsed.source.slice(s.range.start, s.range.end)),
    ).toEqual(["Intro sentence goes here.", "Second one is here now."]);
  });

  it("has offsets in the source without a byte order mark", () => {
    const bom = String.fromCodePoint(0xfeff);
    const { doc, sentences } = page(bom + "Use the SAP portal to begin.\n", []);
    const range = sentences[0]?.range;
    expect(doc.parsed.source.slice(range?.start, range?.end)).toBe(
      "Use the SAP portal to begin.",
    );
  });
});

const EXTRA_DOCS = [
  "Open GitLab Self-Managed and run `kubectl apply` then click **Save**.\n\n" +
    "See [the guide](https://example.com/a) and login to the SAP portal to begin.\n\n" +
    "Please sign in or log in again, Okta users, with `x` and **Save**.\n",
  "To begin, log in to the SAP portal.\n\nAlpha Beta Gamma are three names.\n",
];

describe("buildPageTemplates agrees with buildTemplates and settleTemplate", () => {
  const productsWide = new Set([
    "sap",
    "gitlab",
    "self-managed",
    "okta",
    "alpha",
    "beta",
    "docker",
    "kubernetes",
  ]);
  const terms = createTemplateTerms([logIn, signIn]);

  function check(doc: PreparedDoc): number {
    const stored = buildTemplates(doc, terms);
    const pages = buildPageTemplates(doc, terms, productsWide);
    expect(pages).toHaveLength(stored.length);
    stored.forEach((template, i) => {
      const sentence = pages[i];
      expect(sentence?.text).toBe(settleTemplate(template, productsWide));
      expect(sentence?.line).toBe(template[1]);
      expect(sentence?.range).toEqual({ start: template[3], end: template[4] });
      const count = (sentence?.text.match(/\{[A-Z0-9_]+\}/g) ?? []).length;
      expect(sentence?.slots.map((s) => s.placeholder)).toEqual(
        sentence?.text.match(/\{[A-Z0-9_]+\}/g) ?? [],
      );
      expect(sentence?.slots).toHaveLength(count);
    });
    return stored.length;
  }

  it("matches over the markdown fixtures", () => {
    let total = 0;
    const folder = fileURLToPath(
      new URL("../markdown/fixtures/", import.meta.url),
    );
    for (const name of readdirSync(folder)) {
      if (!name.endsWith(".md") && !name.endsWith(".mdx")) continue;
      const text = readFileSync(folder + name, "utf8").replaceAll("\r\n", "\n");
      const doc = prepareDoc(text, syntaxForPath(name) ?? "markdown");
      if (doc.kind === "prepared") total += check(doc);
    }
    expect(total).toBeGreaterThan(5);
  });

  it("matches over docs with merged products, code, a UI label, a link and groups", () => {
    for (const text of EXTRA_DOCS) {
      expect(check(prepared(text))).toBeGreaterThan(1);
    }
  });
});

describe("ignore comments naming template.rewrite", () => {
  const text = [
    "First sentence is kept here.",
    "",
    "<!-- tulis-ignore template.rewrite -->",
    "",
    "Second sentence is dropped here.",
    "",
    "<!-- tulis-ignore term.sign-in -->",
    "",
    "Third sentence is kept here.",
    "",
    "Fourth sentence is kept here.",
    "",
  ].join("\n");

  it("drops the sentence in both functions", () => {
    const doc = prepared(text);
    const terms = createTemplateTerms([]);
    const expected = [
      "First sentence is kept here.",
      "Third sentence is kept here.",
      "Fourth sentence is kept here.",
    ];
    expect(buildTemplates(doc, terms).map((t) => t[0])).toEqual(expected);
    expect(buildPageTemplates(doc, terms, PRODUCTS).map((s) => s.text)).toEqual(
      expected,
    );
  });

  it("keeps the sentence when the comment names another check", () => {
    const other =
      "<!-- tulis-ignore term.sign-in -->\n\nOnly one sentence here now.\n";
    const doc = prepared(other);
    expect(buildTemplates(doc, createTemplateTerms([]))).toHaveLength(1);
  });

  it("drops a range covering several sentences, not the ones outside", () => {
    const ranged = [
      "Before the range goes here.",
      "",
      "<!-- tulis-ignore-start template.rewrite -->",
      "",
      "Inside one goes here.",
      "",
      "Inside two goes here.",
      "",
      "<!-- tulis-ignore-end -->",
      "",
      "After the range goes here.",
      "",
    ].join("\n");
    const doc = prepared(ranged);
    expect(
      buildPageTemplates(doc, createTemplateTerms([]), PRODUCTS).map(
        (s) => s.text,
      ),
    ).toEqual(["Before the range goes here.", "After the range goes here."]);
  });

  it("already has no sentence under a bare ignore comment", () => {
    const bare =
      "<!-- tulis-ignore -->\n\nHidden sentence goes here.\n\nShown sentence goes here.\n";
    const doc = prepared(bare);
    const terms = createTemplateTerms([]);
    expect(buildTemplates(doc, terms).map((t) => t[0])).toEqual([
      "Shown sentence goes here.",
    ]);
    expect(buildPageTemplates(doc, terms, PRODUCTS).map((s) => s.text)).toEqual(
      ["Shown sentence goes here."],
    );
  });
});

describe("PageSentenceTemplate.plain", () => {
  const plainOf = (text: string, groups: readonly VariantGroup[] = [logIn]) =>
    page(text, groups).sentences.map((s) => s.plain);

  it("is true for plain prose with code, UI, product and group slots", () => {
    expect(
      plainOf("Please login to the SAP portal and run `kubectl` now.\n"),
    ).toEqual([true]);
    expect(plainOf("Then click **Save** to finish the job.\n")).toEqual([true]);
    expect(plainOf("Open GitLab Self-Managed settings now please.\n")).toEqual([
      true,
    ]);
    expect(plainOf("It   wraps\nover   lines here.\n")).toEqual([true]);
  });

  it("is false for a link around ordinary words", () => {
    expect(
      plainOf("Read the [setup guide](https://example.com/a) first.\n"),
    ).toEqual([false]);
  });

  it("is false for emphasis around a normal word", () => {
    expect(plainOf("Read the *setup* guide first today.\n")).toEqual([false]);
    expect(plainOf("Read the _setup_ guide first today.\n")).toEqual([false]);
    expect(plainOf("Read the ~~setup~~ guide first today.\n")).toEqual([false]);
  });

  it("is false for an HTML entity, a backslash escape and inline HTML", () => {
    expect(plainOf("Read this &mdash; then continue now.\n")).toEqual([false]);
    expect(plainOf("Read the 2 \\* 3 rule first today.\n")).toEqual([false]);
    // An inline comment is not masked, so its source sits between tokens.
    expect(plainOf("Read the <!-- c --> guide first today.\n")).toEqual([
      false,
    ]);
  });

  it("is true when strong text or inline HTML is a slot", () => {
    // Masked as {UI} and {HTML}: the slot value keeps the source as written.
    expect(plainOf("Read the **setup** guide first today.\n")).toEqual([true]);
    expect(plainOf("Read the <span>setup</span> guide first.\n")).toEqual([
      true,
    ]);
  });

  it("is false when a link wraps a slot", () => {
    expect(
      plainOf("Turn on [SAP portal](https://example.com) now please.\n"),
    ).toEqual([false]);
  });

  it("is false for a hyphenated product word, which could be two words elsewhere", () => {
    // "GitLab-hosted" is one token, so the whole word is the {PRODUCT} slot.
    const doc = prepared("Please turn on GitLab-hosted runners for now.\n");
    const names = new Set(["gitlab-hosted"]);
    const [sentence] = buildPageTemplates(doc, createTemplateTerms([]), names);
    expect(sentence?.text).toBe("Please turn on {PRODUCT} runners for now.");
    expect(sentence?.slots).toHaveLength(1);
    expect(sentence?.plain).toBe(false);
    const linked = prepared(
      "Please turn on [GitLab-hosted runners](https://x.y) now.\n",
    );
    expect(
      buildPageTemplates(linked, createTemplateTerms([]), names)[0]?.plain,
    ).toBe(false);
  });
});
