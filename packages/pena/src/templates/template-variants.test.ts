import { describe, expect, it } from "vitest";
import {
  MAX_TEMPLATES_PER_SLOT,
  MAX_TEMPLATE_VARIANT_EXAMPLES,
  MAX_TEMPLATE_VARIANT_WORDS,
} from "../discovery/pending-types.js";
import type { TemplateCount } from "./template-types.js";
import {
  findTemplateVariants,
  findTemplateVariantsWithLimits,
} from "./template-variants.js";

/** A counts map from [text, docs] rows; hashes are h0, h1 ... in row order. */
function counts(
  rows: readonly (readonly [string, number])[],
): ReadonlyMap<string, TemplateCount> {
  return new Map(
    rows.map(
      ([text, docs], i) =>
        [`h${String(i).padStart(5, "0")}`, { text, uses: docs, docs }] as const,
    ),
  );
}

describe("findTemplateVariants: fixed answers", () => {
  it("pairs click and select", () => {
    const result = findTemplateVariants(
      counts([
        ["Click the {UI} button.", 5],
        ["Select the {UI} button.", 3],
      ]),
    );
    expect(result).toEqual({
      pairs: [
        {
          words: ["click", "select"],
          templatePairs: 1,
          docs: 3,
          examples: [
            {
              first: "Click the {UI} button.",
              second: "Select the {UI} button.",
            },
          ],
        },
      ],
      pairsOverLimit: 0,
      slotOverflow: 0,
    });
  });

  it("counts two template pairs for click and select, and a button and tab pair", () => {
    const result = findTemplateVariants(
      counts([
        ["Click the {UI} button.", 5],
        ["Select the {UI} button.", 3],
        ["Click the {UI} tab.", 4],
        ["Select the {UI} tab.", 2],
      ]),
    );
    expect(result.pairs.map((p) => [p.words, p.templatePairs, p.docs])).toEqual(
      [
        // button and tab: min(5, 4) + min(3, 2) = 6 docs, so it sorts first.
        [["button", "tab"], 2, 6],
        [["click", "select"], 2, 5],
      ],
    );
  });

  it("gives no pair for texts that differ only in punctuation", () => {
    expect(
      findTemplateVariants(
        counts([
          ["Create the Pod:", 2],
          ["Create the Pod.", 2],
        ]),
      ).pairs,
    ).toEqual([]);
  });

  it("gives no pair for numbers", () => {
    expect(
      findTemplateVariants(
        counts([
          ["Removed in {PRODUCT} 19.4.", 2],
          ["Removed in {PRODUCT} 19.6.", 2],
        ]),
      ).pairs,
    ).toEqual([]);
  });

  it("gives no pair for two placeholders", () => {
    expect(
      findTemplateVariants(
        counts([
          ["Select the {UI} button.", 2],
          ["Select the {CODE} button.", 2],
        ]),
      ).pairs,
    ).toEqual([]);
  });

  it("does not drop small words", () => {
    const result = findTemplateVariants(
      counts([
        ["Open a {PRODUCT} console.", 2],
        ["Open the {PRODUCT} console.", 2],
      ]),
    );
    expect(result.pairs.map((p) => p.words)).toEqual([["a", "the"]]);
  });
});

/** An e with an acute accent, built so the source stays plain. */
const E = "caf" + String.fromCodePoint(0xe9);

describe("findTemplateVariants: word rules", () => {
  it("gives no pair when a word has a digit, slash, dot or underscore", () => {
    for (const [a, b] of [
      ["v2", "v3"],
      ["a1b", "a2b"],
      ["a/b", "a/c"],
      ["x.y", "x.z"],
      ["foo_bar", "foo_baz"],
    ] as const) {
      const result = findTemplateVariants(
        counts([
          [`Use ${a} here now`, 2],
          [`Use ${b} here now`, 2],
        ]),
      );
      expect(result.pairs).toEqual([]);
    }
  });

  it("accepts hyphens, apostrophes and non-ASCII letters inside a word", () => {
    const result = findTemplateVariants(
      counts([
        ["Use the e-mail here", 2],
        ["Use the don't here", 2],
        [`Use the ${E} here`, 2],
      ]),
    );
    expect(result.pairs.map((p) => p.words.join("+")).sort()).toEqual([
      `${E}+don't`,
      `${E}+e-mail`,
      "don't+e-mail",
    ]);
  });

  it("drops a punctuation-only word before comparing", () => {
    const result = findTemplateVariants(
      counts([
        ["Use - one here", 2],
        ["Use two here", 2],
      ]),
    );
    expect(result.pairs.map((p) => p.words)).toEqual([["one", "two"]]);
  });

  it("gives no pair for templates that differ in two positions", () => {
    expect(
      findTemplateVariants(
        counts([
          ["Click the {UI} button.", 2],
          ["Select a {UI} button.", 2],
        ]),
      ).pairs,
    ).toEqual([]);
  });

  it("gives no pair for different lengths", () => {
    expect(
      findTemplateVariants(
        counts([
          ["Click the {UI} button.", 2],
          ["Click the {UI} button now.", 2],
        ]),
      ).pairs,
    ).toEqual([]);
  });

  it("counts a pair that differs in one position once", () => {
    const result = findTemplateVariants(
      counts([
        ["Click the big red button.", 2],
        ["Select the big red button.", 2],
      ]),
    );
    expect(result.pairs.map((p) => p.templatePairs)).toEqual([1]);
  });

  it("is not fooled by key lists that would join to the same text", () => {
    // "a:b c" and "a c:b" must not share a slot by accident.
    expect(
      findTemplateVariants(
        counts([
          ["Use ab c", 2],
          ["Use a bc", 2],
        ]),
      ).pairs,
    ).toEqual([]);
  });
});

describe("findTemplateVariants: word count limits", () => {
  it("leaves out templates with fewer than 3 words", () => {
    expect(
      findTemplateVariants(
        counts([
          ["Click it", 2],
          ["Select it", 2],
        ]),
      ).pairs,
    ).toEqual([]);
  });

  it("takes templates with exactly 3 words", () => {
    expect(
      findTemplateVariants(
        counts([
          ["Click the button", 2],
          ["Select the button", 2],
        ]),
      ).pairs.length,
    ).toBe(1);
  });

  it("takes the word limit and leaves out one more word", () => {
    const filler = (n: number): string =>
      Array.from({ length: n }, () => "word").join(" ");
    const atLimit = MAX_TEMPLATE_VARIANT_WORDS - 1;
    const kept = findTemplateVariants(
      counts([
        [`Click ${filler(atLimit)}`, 2],
        [`Select ${filler(atLimit)}`, 2],
      ]),
    );
    expect(kept.pairs.length).toBe(1);
    const over = findTemplateVariants(
      counts([
        [`Click ${filler(atLimit + 1)}`, 2],
        [`Select ${filler(atLimit + 1)}`, 2],
      ]),
    );
    expect(over.pairs).toEqual([]);
  });
});

describe("findTemplateVariants: slot cut", () => {
  function slotRows(count: number): [string, number][] {
    // All share "Use the X tool" slots; docs fall as the number grows.
    return Array.from({ length: count }, (_, i) => [
      `Use the ${"w".repeat(i + 1)} tool`,
      1000 - i,
    ]);
  }

  it("keeps the most-docs templates of a full slot and counts the rest", () => {
    const extra = 3;
    const rows = slotRows(MAX_TEMPLATES_PER_SLOT + extra);
    const result = findTemplateVariants(counts(rows));
    expect(result.slotOverflow).toBe(extra);
    const limit = MAX_TEMPLATES_PER_SLOT;
    expect(result.pairs.reduce((sum, p) => sum + p.templatePairs, 0)).toBe(
      (limit * (limit - 1)) / 2,
    );
  });

  it("does not count a template as overflow below the cap", () => {
    expect(
      findTemplateVariants(counts(slotRows(MAX_TEMPLATES_PER_SLOT)))
        .slotOverflow,
    ).toBe(0);
  });

  it("cuts the same templates whatever the map order", () => {
    const rows = slotRows(MAX_TEMPLATES_PER_SLOT + 5);
    const forward = findTemplateVariants(counts(rows));
    const backward = findTemplateVariants(new Map([...counts(rows)].reverse()));
    expect(backward).toEqual(forward);
  });
});

describe("findTemplateVariants: pair cap", () => {
  const rows: [string, number][] = [
    ["Use alpha tool", 2],
    ["Use beta tool", 2],
    ["Use gamma tool", 2],
    ["Run alpha now", 2],
    ["Run beta now", 2],
  ];

  it("counts a template pair that would start a new word pair after the cap", () => {
    const all = findTemplateVariantsWithLimits(counts(rows), { maxPairs: 100 });
    expect(all.pairs.length).toBe(3);
    const capped = findTemplateVariantsWithLimits(counts(rows), {
      maxPairs: 1,
    });
    expect(capped.pairs.length).toBe(1);
    expect(capped.pairsOverLimit).toBe(2);
  });

  it("keeps counting pairs already kept", () => {
    const capped = findTemplateVariantsWithLimits(counts(rows), {
      maxPairs: 1,
    });
    expect(capped.pairs[0]?.words).toEqual(["alpha", "beta"]);
    expect(capped.pairs[0]?.templatePairs).toBe(2);
  });
});

describe("findTemplateVariants: examples and order", () => {
  it("keeps the strongest examples, at most the limit", () => {
    const rows: [string, number][] = [];
    for (let i = 0; i < MAX_TEMPLATE_VARIANT_EXAMPLES + 2; i += 1) {
      const tail = "x".repeat(i + 1);
      rows.push([`Click the ${tail} thing`, 10 + i]);
      rows.push([`Select the ${tail} thing`, 10 + i]);
    }
    // The tails differ, so the pairs are separate template pairs for one word pair.
    const [pair] = findTemplateVariants(counts(rows)).pairs;
    expect(pair?.templatePairs).toBe(MAX_TEMPLATE_VARIANT_EXAMPLES + 2);
    expect(pair?.examples.length).toBe(MAX_TEMPLATE_VARIANT_EXAMPLES);
    expect(pair?.examples[0]?.first).toBe(
      `Click the ${"x".repeat(MAX_TEMPLATE_VARIANT_EXAMPLES + 2)} thing`,
    );
  });

  it("puts the template with words[0] first even when it was seen second", () => {
    const [pair] = findTemplateVariants(
      counts([
        ["Select the {UI} button.", 9],
        ["Click the {UI} button.", 2],
      ]),
    ).pairs;
    expect(pair?.examples[0]).toEqual({
      first: "Click the {UI} button.",
      second: "Select the {UI} button.",
    });
  });

  it("sorts by template pairs, then docs, then words", () => {
    const rows: [string, number][] = [
      ["Use alpha tool", 2],
      ["Use beta tool", 2],
      ["Run gamma now", 7],
      ["Run delta now", 7],
      ["See epsilon here", 7],
      ["See zeta here", 7],
    ];
    expect(
      findTemplateVariants(counts(rows)).pairs.map((p) => p.words),
    ).toEqual([
      ["delta", "gamma"],
      ["epsilon", "zeta"],
      ["alpha", "beta"],
    ]);
  });

  it("gives equal output for any map order", () => {
    const rows: [string, number][] = [
      ["Click the {UI} button.", 5],
      ["Select the {UI} button.", 3],
      ["Click the {UI} tab.", 4],
      ["Select the {UI} tab.", 2],
      ["Press the {UI} tab.", 2],
    ];
    const forward = counts(rows);
    const reversed = new Map([...forward].reverse());
    const shuffled = new Map(
      [...forward].sort((a, b) => (a[1].text < b[1].text ? 1 : -1)),
    );
    const expected = findTemplateVariants(forward);
    expect(findTemplateVariants(reversed)).toEqual(expected);
    expect(findTemplateVariants(shuffled)).toEqual(expected);
  });

  it("handles an empty map and odd keys like __proto__", () => {
    expect(findTemplateVariants(new Map())).toEqual({
      pairs: [],
      pairsOverLimit: 0,
      slotOverflow: 0,
    });
    const result = findTemplateVariants(
      counts([
        ["Use constructor here", 2],
        ["Use toString here", 2],
      ]),
    );
    expect(result.pairs.map((p) => p.words)).toEqual([
      ["constructor", "tostring"],
    ]);
  });
});
