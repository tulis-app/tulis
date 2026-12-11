import { expectLinearTime } from "@tulis/testkit";
import { describe, expect, it } from "vitest";
import { fillBackTemplate, type SlotValue } from "./fill-back.js";
import type { PageSentenceTemplate } from "./template-types.js";

function sentenceWith(count: number, key: string): PageSentenceTemplate {
  const text = Array.from({ length: count }, () => key).join(" ");
  return {
    text,
    line: 1,
    plain: true,
    range: { start: 0, end: 1 },
    slots: Array.from({ length: count }, (_, i) => ({
      placeholder: key,
      range: { start: i, end: i + 1 },
    })),
  };
}

const plain: SlotValue = () => "v";

describe("fillBackTemplate on hostile text", () => {
  it("fills 10,000 placeholders in one pass", () => {
    const sentence = sentenceWith(10_000, "{UI}");
    const result = fillBackTemplate(sentence.text, sentence, false, plain);
    expect(result).toBe(Array.from({ length: 10_000 }, () => "v").join(" "));
  });

  it("runs in linear time over placeholders", () => {
    expectLinearTime({
      prepare: (count) => {
        const sentence = sentenceWith(count, "{UI}");
        return () => fillBackTemplate(sentence.text, sentence, false, plain);
      },
      // Alone on a quiet Mac: sizes 5,000 to 80,000 take 1, 5 and 21 ms. Limits
      // and floor are at least 20 times that. A copy of the earlier placeholders
      // for each placeholder takes about 4,000 ms at 80,000.
      probe: { size: 2000, limitMs: 300 },
      sizes: [5000, 20_000, 80_000],
      smallLimitMs: 400,
      largeLimitMs: 800,
      slack: 3,
      floorMs: 600,
    });
  });

  it("runs in linear time over runs of braces and key characters", () => {
    const sentence = sentenceWith(1, "{UI}");
    expectLinearTime({
      prepare: (size) => {
        const template = "{".repeat(size) + "A".repeat(size) + "{UI}";
        return () => fillBackTemplate(template, sentence, false, plain);
      },
      probe: { size: 5000, limitMs: 300 },
      sizes: [20_000, 40_000, 80_000],
      smallLimitMs: 400,
      largeLimitMs: 800,
      slack: 3,
      floorMs: 50,
    });
  });

  it("runs in linear time over unclosed keys and stray closing braces", () => {
    const sentence = sentenceWith(1, "{UI}");
    expectLinearTime({
      prepare: (size) => {
        const template = "{AB}}}".repeat(size) + "{AB".repeat(size) + "{UI}";
        return () => fillBackTemplate(template, sentence, false, plain);
      },
      // Alone on a quiet Mac: size 40,000 takes 3 ms; the floor is at least 20
      // times that. A scan to the next "}" for each "{" takes about 300 ms.
      probe: { size: 2000, limitMs: 300 },
      sizes: [10_000, 20_000, 40_000],
      smallLimitMs: 100,
      largeLimitMs: 800,
      slack: 3,
      floorMs: 80,
    });
  });

  it("does not fill again a value that holds a placeholder", () => {
    const sentence = sentenceWith(2, "{UI}");
    const result = fillBackTemplate(
      "{UI} then {UI}",
      sentence,
      false,
      () => "{PRODUCT}{UI}",
    );
    expect(result).toBe("{PRODUCT}{UI} then {PRODUCT}{UI}");
  });
});
