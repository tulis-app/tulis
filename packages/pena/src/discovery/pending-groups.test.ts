import { describe, expect, it } from "vitest";
import type { VariantGroup } from "../config/variants-types.js";
import type { CandidatePair } from "../history/history-model.js";
import { MAX_ID_LENGTH } from "../config/check-variants.js";
import { findPendingGroups } from "./pending-groups.js";
import {
  MAX_PENDING_GROUPS,
  type TemplateVariantPair,
  type TemplateVariantResult,
} from "./pending-types.js";
import { isValidId } from "./review-ids.js";

const A = "aa".repeat(20);

function templatePair(
  a: string,
  b: string,
  templatePairs: number,
  docs = templatePairs,
): TemplateVariantPair {
  return {
    words: a < b ? [a, b] : [b, a],
    templatePairs,
    docs,
    examples: [{ first: `Use ${a} here.`, second: `Use ${b} here.` }],
  };
}

function templates(
  ...pairs: readonly TemplateVariantPair[]
): TemplateVariantResult {
  return { pairs, pairsOverLimit: 0, slotOverflow: 0 };
}

const NO_TEMPLATES = templates();

function candidate(a: string, b: string, commits: number): CandidatePair {
  return {
    words: a < b ? [a, b] : [b, a],
    directions: [{ from: a, to: b, swaps: commits, commits, newestTime: 5 }],
    commits,
    examples: [{ commit: A, path: "docs/a.md", line: 3 }],
  };
}

function find(
  parts: Partial<Parameters<typeof findPendingGroups>[0]> = {},
): ReturnType<typeof findPendingGroups> {
  return findPendingGroups({
    templates: NO_TEMPLATES,
    candidates: undefined,
    groups: [],
    rejected: [],
    ...parts,
  });
}

const CLICK_GROUP: VariantGroup = {
  id: "click-select",
  kind: "synonym",
  variants: ["click", "select"],
  source: "team",
};

describe("findPendingGroups: fixed answers", () => {
  it("puts one history candidate and one template pair together as click-select", () => {
    const result = find({
      templates: templates(templatePair("click", "select", 2, 4)),
      candidates: [candidate("click", "select", 3)],
    });
    expect(result.overLimit).toBe(0);
    expect(result.groups).toHaveLength(1);
    const [group] = result.groups;
    expect(group?.id).toBe("click-select");
    expect(group?.words).toEqual(["click", "select"]);
    expect(group?.templates).toEqual({
      templatePairs: 2,
      docs: 4,
      examples: [{ first: "Use click here.", second: "Use select here." }],
    });
    expect(group?.history?.commits).toBe(3);
  });

  it("puts the group with both kinds of evidence first", () => {
    const result = find({
      templates: templates(
        templatePair("click", "select", 2),
        templatePair("tap", "touch", 9),
      ),
      candidates: [candidate("click", "select", 3)],
    });
    expect(result.groups.map((g) => g.id)).toEqual([
      "click-select",
      "tap-touch",
    ]);
  });

  it("drops a history candidate with 1 commit and keeps one with 2", () => {
    expect(
      find({ candidates: [candidate("click", "select", 1)] }).groups,
    ).toEqual([]);
    const kept = find({ candidates: [candidate("click", "select", 2)] });
    expect(kept.groups).toHaveLength(1);
    expect(kept.groups[0]?.templates).toBeUndefined();
    expect(kept.groups[0]?.history?.commits).toBe(2);
  });

  it("drops a template pair with 1 pair and keeps one with 2, history undefined", () => {
    expect(
      find({ templates: templates(templatePair("click", "select", 1)) }).groups,
    ).toEqual([]);
    const kept = find({
      templates: templates(templatePair("click", "select", 2)),
    });
    expect(kept.groups[0]?.history).toBeUndefined();
  });

  it("keeps the weak evidence of one source when the other source passes", () => {
    const result = find({
      templates: templates(templatePair("click", "select", 1)),
      candidates: [candidate("click", "select", 5)],
    });
    expect(result.groups[0]?.templates?.templatePairs).toBe(1);
    expect(result.groups[0]?.history?.commits).toBe(5);
  });

  it("leaves out alpha/beta, create/delete and a/the", () => {
    const result = find({
      templates: templates(
        templatePair("create", "delete", 6),
        templatePair("a", "the", 16),
      ),
      candidates: [candidate("alpha", "beta", 12)],
    });
    expect(result.groups).toEqual([]);
  });

  it("leaves out a rejected pair, whatever the case and order", () => {
    const result = find({
      templates: templates(templatePair("click", "select", 4)),
      rejected: [{ variants: ["Select", "click"] }],
    });
    expect(result.groups).toEqual([]);
  });

  it("leaves out a rejected pair written with a non-breaking hyphen, as the pair is spelled in swap spelling", () => {
    const hyphen = String.fromCodePoint(0x2011);
    const pair = templates(templatePair(`e${hyphen}mail`, "message", 4));
    expect(find({ templates: pair }).groups).toHaveLength(1);
    expect(
      find({
        templates: pair,
        rejected: [{ variants: [`e${hyphen}mail`, "message"] }],
      }).groups,
    ).toEqual([]);
  });

  it("leaves out words a group in use lists, and a rejected entry for other words does not hide it", () => {
    const login: VariantGroup = {
      id: "login",
      kind: "verb-noun",
      noun: "login",
      verb: "log in",
      source: "seed",
    };
    expect(
      find({
        candidates: [candidate("log in", "login", 5)],
        groups: [login],
      }).groups,
    ).toEqual([]);
    const signIn: VariantGroup = {
      id: "sign-in",
      kind: "synonym",
      variants: ["log in", "sign in"],
      source: "team",
    };
    expect(
      find({
        candidates: [candidate("log in", "sign in", 5)],
        groups: [signIn],
      }).groups,
    ).toEqual([]);
    expect(
      find({
        candidates: [candidate("log in", "sign in", 5)],
        rejected: [{ variants: ["click", "select"] }],
      }).groups,
    ).toHaveLength(1);
  });

  it("leaves out a pair when one word is a form of a group's word", () => {
    expect(
      find({
        candidates: [candidate("clicking", "selects", 5)],
        groups: [CLICK_GROUP],
      }).groups,
    ).toEqual([]);
  });
});

describe("findPendingGroups: the other rules", () => {
  it("leaves out forms of one word", () => {
    expect(
      find({ candidates: [candidate("click", "clicks", 9)] }).groups,
    ).toEqual([]);
  });

  it("leaves out a side that is not fit for a swap", () => {
    expect(
      find({ candidates: [candidate("one two three four", "x", 9)] }).groups,
    ).toEqual([]);
    expect(find({ candidates: [candidate("v2", "v3", 9)] }).groups).toEqual([]);
  });

  it("leaves out a side that is only small words, whichever side it is", () => {
    expect(
      find({ candidates: [candidate("to the", "zebra", 9)] }).groups,
    ).toEqual([]);
    expect(
      find({ candidates: [candidate("click", "to the", 9)] }).groups,
    ).toEqual([]);
  });

  it("uses one spelling for both sources", () => {
    const result = find({
      templates: templates(templatePair("e-mail", "message", 3)),
      candidates: [candidate("e-mail", "message", 3)],
    });
    expect(result.groups).toHaveLength(1);
    expect(result.groups[0]?.templates).toBeDefined();
    expect(result.groups[0]?.history).toBeDefined();
  });

  it("turns the examples around when the swap spelling reverses the words", () => {
    // U+2011 sorts after "-" in code unit order but is written as "-".
    const hyphen = String.fromCodePoint(0x2011);
    const result = find({
      templates: {
        pairs: [
          {
            words: ["e-b", `e${hyphen}a`],
            templatePairs: 2,
            docs: 2,
            examples: [{ first: "Uses e-b.", second: "Uses e-a." }],
          },
        ],
        pairsOverLimit: 0,
        slotOverflow: 0,
      },
    });
    expect(result.groups[0]?.words).toEqual(["e-a", "e-b"]);
    expect(result.groups[0]?.templates?.examples).toEqual([
      { first: "Uses e-a.", second: "Uses e-b." },
    ]);
  });

  it("leaves out a pair only when both words are in one fixed set", () => {
    expect(
      find({ candidates: [candidate("monday", "friday", 5)] }).groups,
    ).toEqual([]);
    expect(
      find({ candidates: [candidate("note", "warning", 5)] }).groups,
    ).toEqual([]);
    expect(
      find({ candidates: [candidate("monday", "click", 5)] }).groups,
    ).toHaveLength(1);
  });

  it("orders by both kinds, then template pairs plus commits, then words", () => {
    const result = find({
      templates: templates(
        templatePair("tap", "touch", 4),
        templatePair("press", "push", 2),
        templatePair("click", "select", 2),
      ),
      candidates: [
        candidate("choose", "pick", 3),
        candidate("grab", "take", 3),
        candidate("click", "select", 2),
      ],
    });
    expect(result.groups.map((g) => g.words.join("+"))).toEqual([
      "click+select",
      "tap+touch",
      "choose+pick",
      "grab+take",
      "press+push",
    ]);
  });

  it("keeps at most the cap and counts the rest", () => {
    const pairs: TemplateVariantPair[] = [];
    for (let i = 0; i < MAX_PENDING_GROUPS + 7; i += 1) {
      pairs.push(templatePair(`alpha${letters(i)}`, `omega${letters(i)}`, 2));
    }
    const result = find({ templates: templates(...pairs) });
    expect(result.groups).toHaveLength(MAX_PENDING_GROUPS);
    expect(result.overLimit).toBe(7);
  });

  it("copies the stored evidence instead of sharing it", () => {
    const stored = candidate("click", "select", 3);
    const result = find({ candidates: [stored] });
    expect(result.groups[0]?.history).not.toBe(stored);
    expect(result.groups[0]?.history?.directions[0]).not.toBe(
      stored.directions[0],
    );
  });
});

/** A letters-only name for a number. */
function letters(n: number): string {
  let rest = n;
  let text = "";
  do {
    text += String.fromCharCode(97 + (rest % 26));
    rest = Math.floor(rest / 26);
  } while (rest > 0);
  return text;
}

describe("findPendingGroups: ids", () => {
  it("joins the two words with a hyphen", () => {
    expect(
      find({ candidates: [candidate("click", "select", 3)] }).groups[0]?.id,
    ).toBe("click-select");
  });

  it("turns spaces into hyphens", () => {
    expect(
      find({ candidates: [candidate("log in", "sign in", 3)] }).groups[0]?.id,
    ).toBe("log-in-sign-in");
  });

  it("gives another id when a group in use has the one it would take", () => {
    const taken: VariantGroup = {
      id: "click-select",
      kind: "synonym",
      variants: ["other", "thing"],
      source: "team",
    };
    expect(
      find({
        candidates: [candidate("click", "select", 3)],
        groups: [taken],
      }).groups[0]?.id,
    ).toBe("click-select-2");
  });

  it("gives pending groups with the same slug different ids, in output order", () => {
    // The first word has a letter with a diaeresis; the slug drops it.
    const e = String.fromCodePoint(0xeb);
    const result = find({
      candidates: [
        candidate(`zo${e}x`, "puppy", 4),
        candidate("zoxx", "puppy", 3),
        candidate("zo-x", "puppy", 2),
      ],
    });
    const ids = result.groups.map((g) => g.id);
    expect(new Set(ids).size).toBe(3);
    expect(ids.every(isValidId)).toBe(true);
  });

  it("gives group when no letters of a word are left", () => {
    const sigma = String.fromCodePoint(0x3c3);
    const omega = String.fromCodePoint(0x3c9);
    const result = find({ candidates: [candidate(sigma, omega, 3)] });
    expect(result.groups.map((g) => g.id)).toEqual(["group"]);
  });

  it("gives group-2 for a second group with nothing left", () => {
    const result = find({
      candidates: [
        candidate(String.fromCodePoint(0x3c3), String.fromCodePoint(0x3c9), 4),
        candidate(String.fromCodePoint(0x3b1), String.fromCodePoint(0x3b2), 3),
      ],
    });
    expect(result.groups.map((g) => g.id)).toEqual(["group", "group-2"]);
  });

  it("keeps a long pair of words within the id length", () => {
    const result = find({
      candidates: [candidate("a".repeat(100), "b".repeat(100), 3)],
    });
    const id = result.groups[0]?.id ?? "";
    expect(id.length).toBeLessThanOrEqual(MAX_ID_LENGTH);
    expect(isValidId(id)).toBe(true);
  });

  it("gives only valid ids for hostile words", () => {
    const bidi = String.fromCodePoint(0x202e);
    const words = ["x/../y", `a b${bidi}c`, "q\nr", "p-q", "m'n", "ab-"];
    const candidates = words.map((word, i) =>
      candidate(word, `zz${letters(i)}`, 3),
    );
    for (const group of find({ candidates }).groups) {
      expect(isValidId(group.id)).toBe(true);
    }
  });
});

describe("findPendingGroups: spelling keys", () => {
  it("leaves out add-on and addon, which are one word to the matcher", () => {
    expect(
      find({ templates: templates(templatePair("add-on", "addon", 4)) }).groups,
    ).toEqual([]);
  });

  it("leaves out a pair that a verb-noun group covers by spelling key", () => {
    const addon: VariantGroup = {
      id: "addon",
      kind: "verb-noun",
      noun: "add-on",
      verb: "add on",
      source: "seed",
    };
    const pair = templates(templatePair("addon", "add on", 4));
    expect(find({ templates: pair }).groups).toHaveLength(0);
    expect(find({ templates: pair, groups: [addon] }).groups).toEqual([]);
    const other = templates(templatePair("addon", "plugin", 4));
    expect(find({ templates: other, groups: [addon] }).groups).toHaveLength(1);
  });

  it("leaves out words with the same key written with a hyphen and a space", () => {
    expect(
      find({ candidates: [candidate("log-in", "log in", 5)] }).groups,
    ).toEqual([]);
  });
});

describe("findPendingGroups: words variants.yaml can't hold", () => {
  const bidi = String.fromCodePoint(0x202e);

  it("keeps a 100-character word and drops a 101-character word", () => {
    const kept = find({
      candidates: [candidate("a".repeat(100), "bravo", 3)],
    });
    expect(kept.groups).toHaveLength(1);
    const dropped = find({
      candidates: [candidate("a".repeat(101), "bravo", 3)],
    });
    expect(dropped).toEqual({ groups: [], overLimit: 0 });
  });

  it("drops a word with a text-direction control", () => {
    const result = find({
      candidates: [candidate(`ab${bidi}cd`, "bravo", 3)],
    });
    expect(result).toEqual({ groups: [], overLimit: 0 });
  });

  it("does not count a dropped pair towards the limit", () => {
    const long = candidate("a".repeat(101), "bravo", 9);
    const others = Array.from({ length: MAX_PENDING_GROUPS }, (_, i) =>
      candidate(`word${letters(i)}`, `zebra${letters(i)}`, 2),
    );
    const result = find({ candidates: [long, ...others] });
    expect(result.groups).toHaveLength(MAX_PENDING_GROUPS);
    expect(result.overLimit).toBe(0);
  });
});
