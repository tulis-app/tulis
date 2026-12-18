import { expectLinearTime } from "@tulis/testkit";
import { describe, expect, it } from "vitest";
import {
  MAX_TEMPLATES_PER_SLOT,
  MAX_TEMPLATE_VARIANT_WORDS,
} from "../discovery/pending-types.js";
import type { TemplateCount } from "./template-types.js";
import { findTemplateVariants } from "./template-variants.js";

/** A letters-only word that is different for every number: 0 gives "aaaax", 27 gives "aabbx". */
function wordOf(n: number): string {
  let rest = n;
  let word = "";
  for (let i = 0; i < 4; i += 1) {
    word += String.fromCharCode(97 + (rest % 26));
    rest = Math.floor(rest / 26);
  }
  return word + "x";
}

/**
 * Templates of 30 words in groups that share slots: every group has the same
 * 29 words and one different word, so each group fills one slot at the cap.
 */
function manyTemplates(count: number): Map<string, TemplateCount> {
  const map = new Map<string, TemplateCount>();
  const base = Array.from({ length: MAX_TEMPLATE_VARIANT_WORDS - 1 }, (_, i) =>
    wordOf(i),
  );
  for (let i = 0; i < count; i += 1) {
    const group = Math.floor(i / 60);
    const words = [...base];
    // Groups differ in their first word so slots stay separate; members
    // differ in the last one.
    words[0] = wordOf(500 + group);
    words.push(wordOf(i));
    map.set(`h${String(i)}`, {
      text: words.join(" "),
      uses: 2,
      docs: 2 + (i % 7),
    });
  }
  return map;
}

/** Templates of 30 words that all share one slot: only the last word differs. */
function oneSlot(count: number): Map<string, TemplateCount> {
  const base = Array.from({ length: MAX_TEMPLATE_VARIANT_WORDS - 1 }, (_, i) =>
    wordOf(i),
  );
  const map = new Map<string, TemplateCount>();
  for (let i = 0; i < count; i += 1) {
    map.set(`h${String(i)}`, {
      text: [...base, wordOf(1000 + i)].join(" "),
      uses: 2,
      docs: 2 + (i % 7),
    });
  }
  return map;
}

describe("findTemplateVariants timing", () => {
  // The slot cap keeps one slot linear. Without it, n templates in one slot
  // make n * n / 2 pairs; the mutant tried was a slot cap of n (no cap).
  it(
    "is linear in the number of templates in one slot",
    { timeout: 30_000 },
    () => {
      expectLinearTime({
        prepare: (size) => {
          const templates = oneSlot(size);
          return () => findTemplateVariants(templates);
        },
        probe: { size: 1_500, limitMs: 1000 },
        sizes: [1_000, 2_000, 4_000, 8_000],
        smallLimitMs: 1000,
        largeLimitMs: 2000,
        slack: 4,
        floorMs: 500,
      });
    },
  );

  // A guard: 20,000 templates of 30 words in many slots, so the cost is the
  // slot work per template; the slot cap test above carries the proof.
  it("finishes 20,000 templates of 30 words", { timeout: 30_000 }, () => {
    const templates = manyTemplates(20_000);
    const started = performance.now();
    const result = findTemplateVariants(templates);
    expect(performance.now() - started).toBeLessThan(10_000);
    expect(result.slotOverflow).toBeGreaterThan(0);
  });
});

describe("findTemplateVariants bounds", () => {
  it("keeps at most the slot cap of members in one slot", () => {
    const templates = new Map<string, TemplateCount>();
    for (let i = 0; i < 5_000; i += 1) {
      templates.set(`h${String(i)}`, {
        text: `Use the ${wordOf(i)} tool`,
        uses: 2,
        docs: 2,
      });
    }
    const result = findTemplateVariants(templates);
    const limit = MAX_TEMPLATES_PER_SLOT;
    expect(result.pairs.reduce((n, p) => n + p.templatePairs, 0)).toBe(
      (limit * (limit - 1)) / 2,
    );
  });

  it("does not put template text in the result beyond the examples", () => {
    const result = findTemplateVariants(manyTemplates(200));
    for (const pair of result.pairs) {
      expect(pair.examples.length).toBeLessThanOrEqual(3);
    }
  });
});
