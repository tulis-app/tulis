import { describe, expect, it } from "vitest";
import { templateHash } from "./count-templates.js";
import { countOwnTemplates, findNearMatch } from "./near-match.js";
import { buildTemplateWordIndex } from "./template-index.js";
import type { NearMatchResult, TemplateCount } from "./template-types.js";

type Row = readonly [text: string, uses: number, docs: number];

/** A counts map keyed by templateHash(text). */
function countsOf(rows: readonly Row[]): Map<string, TemplateCount> {
  return new Map(
    rows.map(
      ([text, uses, docs]) =>
        [templateHash(text), { text, uses, docs }] as const,
    ),
  );
}

function decide(
  rows: readonly Row[],
  sentence: string,
  options: { maxAddedWords?: number; minDocs?: number } = {},
  own: ReadonlyMap<string, number> = new Map(),
): NearMatchResult {
  const counts = countsOf(rows);
  return findNearMatch(buildTemplateWordIndex(counts), counts, sentence, own, {
    maxAddedWords: options.maxAddedWords ?? 1,
    minDocs: options.minDocs ?? 5,
  });
}

function nearText(result: NearMatchResult): string | undefined {
  return result.kind === "near" ? result.match.text : undefined;
}

describe("countOwnTemplates", () => {
  it("counts repeats by hash", () => {
    const own = countOwnTemplates(["A b.", "C d.", "A b."]);
    expect(own.get(templateHash("A b."))).toBe(2);
    expect(own.get(templateHash("C d."))).toBe(1);
    expect(own.size).toBe(2);
  });

  it("is empty for no texts", () => {
    expect(countOwnTemplates([]).size).toBe(0);
  });
});

describe("findNearMatch: exact", () => {
  it("is exact for a common template", () => {
    const result = decide([["Open the app.", 12, 9]], "Open the app.");
    expect(result).toEqual({
      kind: "exact",
      hash: templateHash("Open the app."),
      uses: 12,
      docs: 9,
    });
  });

  it("falls through to the near search when the template is rare", () => {
    const result = decide(
      [
        ["Open the app.", 3, 2],
        ["Open the app now.", 40, 40],
      ],
      "Open the app.",
    );
    expect(nearText(result)).toBe("Open the app now.");
  });

  it("treats docs exactly minDocs as common and one less as not", () => {
    expect(decide([["Open it.", 5, 5]], "Open it.").kind).toBe("exact");
    expect(decide([["Open it.", 5, 4]], "Open it.").kind).toBe("none");
  });

  it("leaves out the own copy: docs minus 1, uses minus own count", () => {
    const own = countOwnTemplates(["Open it.", "Open it."]);
    expect(decide([["Open it.", 9, 6]], "Open it.", {}, own)).toEqual({
      kind: "exact",
      hash: templateHash("Open it."),
      uses: 7,
      docs: 5,
    });
    expect(decide([["Open it.", 9, 5]], "Open it.", {}, own).kind).toBe("none");
  });

  it("clamps uses at 0 when the own count is larger", () => {
    const own = countOwnTemplates(["Open it.", "Open it.", "Open it."]);
    const result = decide([["Open it.", 2, 6]], "Open it.", {}, own);
    expect(result).toMatchObject({ kind: "exact", uses: 0, docs: 5 });
  });
});

describe("findNearMatch: near", () => {
  it("matches the worked example: reordered, 4 word edits", () => {
    const result = decide(
      [["To begin, {SIGN_IN} to the {PRODUCT} portal.", 50, 40]],
      "{SIGN_IN} to the {PRODUCT} portal to begin",
      { maxAddedWords: 1 },
    );
    expect(result).toEqual({
      kind: "near",
      match: {
        hash: templateHash("To begin, {SIGN_IN} to the {PRODUCT} portal."),
        text: "To begin, {SIGN_IN} to the {PRODUCT} portal.",
        uses: 50,
        docs: 40,
        addedWords: 0,
        reordered: true,
        wordEdits: 4,
      },
    });
  });

  it("matches the worked example with maxAddedWords 0", () => {
    const result = decide(
      [["To begin, {SIGN_IN} to the {PRODUCT} portal.", 50, 40]],
      "{SIGN_IN} to the {PRODUCT} portal to begin",
      { maxAddedWords: 0 },
    );
    expect(result.kind).toBe("near");
  });

  it("allows one added word in order when maxAddedWords is 1, not 0", () => {
    const rows: Row[] = [["The output is similar to:", 9, 8]];
    const sentence = "Output is similar to:";
    const result = decide(rows, sentence, { maxAddedWords: 1 });
    expect(result).toMatchObject({
      kind: "near",
      match: { addedWords: 1, reordered: false, wordEdits: 1 },
    });
    expect(decide(rows, sentence, { maxAddedWords: 0 }).kind).toBe("none");
  });

  it("allows two added words at 2, not at 1", () => {
    const rows: Row[] = [["The final output is similar to:", 9, 8]];
    const sentence = "Output is similar to:";
    expect(decide(rows, sentence, { maxAddedWords: 1 }).kind).toBe("none");
    expect(decide(rows, sentence, { maxAddedWords: 2 })).toMatchObject({
      kind: "near",
      match: { addedWords: 2 },
    });
  });

  it("is none for a far sentence (a replaced word)", () => {
    expect(decide([["Open the app.", 9, 8]], "Close the app.").kind).toBe(
      "none",
    );
  });

  it("is none when only punctuation or capitals differ", () => {
    expect(decide([["Open the app.", 9, 8]], "open the app").kind).toBe("none");
    expect(decide([["Open the app.", 9, 8]], "Open the app!").kind).toBe(
      "none",
    );
  });

  it("is none when the template adds a placeholder", () => {
    expect(decide([["Open {UI} the app.", 9, 8]], "Open the app").kind).toBe(
      "none",
    );
  });

  it("is none for an empty sentence", () => {
    expect(decide([["Open the app.", 9, 8]], "...").kind).toBe("none");
  });

  it("does not count a rare template", () => {
    const rows: Row[] = [["Open the app now.", 9, 4]];
    expect(decide(rows, "Open the app").kind).toBe("none");
    expect(decide(rows, "Open the app", { minDocs: 4 }).kind).toBe("near");
  });

  it("leaves out the own copy for near matches", () => {
    const rows: Row[] = [["Open the app now.", 9, 5]];
    const own = countOwnTemplates(["Open the app now.", "Open the app now."]);
    expect(decide(rows, "Open the app", {}, new Map()).kind).toBe("near");
    expect(decide(rows, "Open the app", {}, own).kind).toBe("none");
    const richer: Row[] = [["Open the app now.", 9, 6]];
    expect(decide(richer, "Open the app", {}, own)).toMatchObject({
      kind: "near",
      match: { uses: 7, docs: 5 },
    });
  });
});

describe("findNearMatch: ranking", () => {
  it("prefers fewer added words over more docs", () => {
    const result = decide(
      [
        ["Open the app now.", 90, 90],
        ["App the open.", 9, 5],
      ],
      "open the app",
    );
    expect(nearText(result)).toBe("App the open.");
  });

  it("prefers fewer word edits when added words are equal", () => {
    const result = decide(
      [
        ["D c b a.", 90, 90],
        ["B a c d.", 9, 5],
      ],
      "a b c d",
    );
    expect(nearText(result)).toBe("B a c d.");
  });

  it("prefers more docs when added words and edits are equal", () => {
    const result = decide(
      [
        ["B a c d.", 9, 5],
        ["A c b d.", 9, 9],
      ],
      "a b c d",
    );
    expect(nearText(result)).toBe("A c b d.");
  });

  it("breaks a full tie by hash ascending", () => {
    const rows: Row[] = [
      ["B a c d.", 9, 7],
      ["A c b d.", 9, 7],
    ];
    const low = [...rows.map((r) => templateHash(r[0]))].sort()[0];
    const result = decide(rows, "a b c d");
    expect(result.kind === "near" ? result.match.hash : "").toBe(low);
  });

  it("ranks by docs after leaving out the own copy", () => {
    const own = countOwnTemplates(["A c b d."]);
    const result = decide(
      [
        ["B a c d.", 9, 8],
        ["A c b d.", 9, 8],
      ],
      "a b c d",
      {},
      own,
    );
    expect(nearText(result)).toBe("B a c d.");
  });
});

describe("findNearMatch: settings", () => {
  const rows: Row[] = [["Open the app.", 9, 8]];
  const call = (maxAddedWords: number, minDocs: number): (() => unknown) => {
    return () => decide(rows, "Open it", { maxAddedWords, minDocs });
  };

  it("refuses a bad maxAddedWords", () => {
    expect(call(-1, 5)).toThrow(RangeError);
    expect(call(6, 5)).toThrow(RangeError);
    expect(call(1.5, 5)).toThrow(RangeError);
    expect(call(Number.NaN, 5)).toThrow(RangeError);
  });

  it("refuses a bad minDocs", () => {
    expect(call(1, 0)).toThrow(RangeError);
    expect(call(1, 1.5)).toThrow(RangeError);
  });

  it("accepts the range ends", () => {
    expect(call(0, 1)).not.toThrow();
    expect(call(5, 1)).not.toThrow();
  });
});
