import type { PendingGroup } from "@tulis/pena";
import { describe, expect, it } from "vitest";
import {
  overLimitMessage,
  variantsAcceptedLines,
  variantsAlreadyRejectedMessage,
  variantsRejectedLines,
  variantsListLines,
  variantsRefusedMessage,
  variantsReviewPairLines,
  variantsReviewRejectedMessage,
  variantsUnknownIdMessage,
} from "./variants-messages.js";

const ESC = String.fromCodePoint(0x1b);
const BIDI = String.fromCodePoint(0x202e);
const NEWLINE = String.fromCodePoint(10);

const GROUP: PendingGroup = {
  id: "a-b",
  words: ["a", "b"],
  templates: undefined,
  history: {
    directions: [],
    commits: 1,
    examples: [{ commit: "c".repeat(40), path: "docs/x.md", line: 3 }],
  },
};

describe("variants messages", () => {
  it("writes the singular and plural counts", () => {
    const one = variantsListLines([GROUP], 0).join("\n");
    expect(one).toContain("Tulis found 1 word pair your docs");
    expect(one).toContain("in 1 commit. For example:");
    expect(one).toContain("ccccccc  docs/x.md, line 3");
    const many = variantsListLines([GROUP, GROUP], 0).join("\n");
    expect(many).toContain("Tulis found 2 word pairs your docs");
  });

  it("ends an evidence sentence with a full stop when it has no example", () => {
    const lines = variantsListLines(
      [{ ...GROUP, history: { directions: [], commits: 1, examples: [] } }],
      0,
    );
    expect(lines).toContain(
      "   Editors swapped one for the other in 1 commit.",
    );
  });

  it("writes the over-limit line", () => {
    expect(overLimitMessage(500, 12)).toBe(
      "Tulis shows the strongest 500 pairs. 12 weaker pairs aren't shown.",
    );
    expect(overLimitMessage(2, 1)).toBe(
      "Tulis shows the strongest 2 pairs. 1 weaker pair isn't shown.",
    );
  });

  it("writes the already-rejected line", () => {
    expect(variantsAlreadyRejectedMessage(["Click", "select"])).toBe(
      '"Click" and "select" are already on the rejected list in .tulis/variants.yaml.',
    );
  });

  it("keeps escapes, bidi controls and line breaks out of every value", () => {
    const hostile = `x${ESC}[31m${BIDI}${NEWLINE}y`;
    const texts = [
      variantsUnknownIdMessage(hostile),
      variantsRefusedMessage(hostile),
      variantsAlreadyRejectedMessage([hostile, "b"]),
      variantsAcceptedLines({ ...GROUP, id: hostile, words: [hostile, "b"] }, [
        {
          id: hostile,
          kind: "verb-noun",
          noun: hostile,
          verb: "v",
          source: "seed",
        },
      ]).join("\n"),
      variantsRejectedLines({ ...GROUP, words: [hostile, "b"] }).join("\n"),
      variantsListLines(
        [{ ...GROUP, id: hostile, words: [hostile, "b"] }],
        0,
      ).join("\n"),
    ];
    for (const text of texts) {
      expect(text).not.toContain(ESC);
      expect(text).not.toContain(BIDI);
    }
    for (const text of texts.slice(0, 3)) {
      expect(text).not.toContain(NEWLINE);
    }
  });

  it("keeps escapes and bidi controls out of the review lines", () => {
    const hostile = `x${ESC}[31m${BIDI}y`;
    const group = { ...GROUP, id: hostile, words: [hostile, hostile] as const };
    const texts = [
      variantsReviewPairLines({ ...group, words: [hostile, hostile] }, 1, 2),
      [variantsReviewRejectedMessage({ ...group, words: [hostile, hostile] })],
    ].map((lines) => lines.join("\n"));
    for (const text of texts) {
      expect(text).toContain("x");
      expect(text).not.toContain(ESC);
      expect(text).not.toContain(BIDI);
    }
  });
});
