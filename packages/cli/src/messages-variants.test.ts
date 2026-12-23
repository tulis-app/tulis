import type { PendingGroup } from "@tulis/pena";
import { describe, expect, it } from "vitest";
import {
  overLimitMessage,
  variantsAcceptedLines,
  variantsAddedLines,
  variantsAlreadyRejectedMessage,
  variantsIdTakenMessage,
  variantsListLines,
  variantsNoneMessage,
  variantsNotLookedMessage,
  variantsRefusedMessage,
  variantsRejectedLines,
  variantsReviewPairLines,
  variantsReviewQuestion,
  variantsReviewRepeatMessage,
  variantsReviewSummaryLines,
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

const TEMPLATES: PendingGroup = {
  id: "group-project",
  words: ["group", "project"],
  templates: {
    templatePairs: 4,
    docs: 9,
    examples: [{ first: "Create the group:", second: "Create the project:" }],
  },
  history: undefined,
};

const SEED = {
  id: "log-in",
  kind: "verb-noun",
  noun: "login",
  verb: "log in",
  source: "seed",
} as const;

describe("variants list", () => {
  it("shows the pairs as a table, with a dash for no count", () => {
    expect(variantsListLines([TEMPLATES, GROUP], 0)).toEqual([
      "2 suggested word pairs",
      "",
      "  Words           Sentences  Pages  Edits  ID",
      "  ------------------------------------------------------",
      "  group, project          4      9      -  group-project",
      "  a, b                    -      -      1  a-b",
      "",
      "  One by one  tulis variants review",
      "  Accept      tulis variants accept <ID>",
      "  Reject      tulis variants reject <ID>",
    ]);
  });

  it("says 1 pair, and shows the pairs left out only when there are any", () => {
    const one = variantsListLines([GROUP], 0);
    expect(one[0]).toBe("1 suggested word pair");
    expect(one.join("\n")).not.toContain("weaker");
    expect(variantsListLines([GROUP], 20)).toContain(
      "  + 20 weaker pairs not shown",
    );
    expect(overLimitMessage(1)).toBe("+ 1 weaker pair not shown");
  });
});

describe("variants review wording", () => {
  it("shows a pair with its sentences, then with its edits", () => {
    expect(variantsReviewPairLines(TEMPLATES, 1, 26)).toEqual([
      "1 of 26  group, project",
      '  4 sentences, 9 pages: "Create the group:", "Create the project:"',
    ]);
    expect(variantsReviewPairLines(GROUP, 1200, 1300)).toEqual([
      "1,200 of 1,300  a, b",
      "  1 edit: docs/x.md:3 (ccccccc)",
    ]);
  });

  it("leaves the example out when there is none", () => {
    const bare: PendingGroup = {
      ...GROUP,
      templates: { templatePairs: 1, docs: 1, examples: [] },
      history: { directions: [], commits: 2, examples: [] },
    };
    expect(variantsReviewPairLines(bare, 1, 1).slice(1)).toEqual([
      "  1 sentence, 1 page",
      "  2 edits",
    ]);
  });

  it("words the question and the repeat", () => {
    expect(variantsReviewQuestion()).toBe(
      "One word group? (y, n, Enter = later, q = stop) ",
    );
    expect(variantsReviewRepeatMessage()).toBe("Type y, n, q or Enter.");
  });

  it("ends with the counts, then what to do with the file", () => {
    const counts = { added: 1, rejected: 1, left: 24 };
    expect(variantsReviewSummaryLines(counts)).toEqual([
      "1 added, 1 rejected, 24 left.",
      "Commit .tulis/variants.yaml to share. The next run reads every doc again.",
    ]);
    expect(variantsReviewSummaryLines({ ...counts, added: 0 })).toEqual([
      "0 added, 1 rejected, 24 left.",
      "Commit .tulis/variants.yaml to share.",
    ]);
    expect(
      variantsReviewSummaryLines({ added: 0, rejected: 0, left: 2 }),
    ).toEqual(["0 added, 0 rejected, 2 left."]);
  });
});

describe("variants answers", () => {
  it("words an accept, with a switched-off group only when there is one", () => {
    expect(variantsAcceptedLines(GROUP, [])).toEqual([
      "Added a, b as one word group (a-b)",
      "Commit .tulis/variants.yaml to share. The next run reads every doc again.",
    ]);
    const off =
      'This switches off the built-in group "log-in" (login, log in). Its words are no longer checked unless you add them to one of your groups.';
    expect(variantsAcceptedLines(GROUP, [SEED])[1]).toBe(off);
    expect(variantsAddedLines([SEED])).toEqual(["  Added", `  ${off}`]);
  });

  it("words a reject and the rare lines", () => {
    expect(variantsRejectedLines(GROUP)).toEqual([
      "Rejected a, b. Your team won't be asked again.",
      "Commit .tulis/variants.yaml to share.",
    ]);
    expect(variantsAlreadyRejectedMessage(["Click", "select"])).toBe(
      "Click, select is already rejected.",
    );
    expect(variantsIdTakenMessage("x")).toBe(
      'Not added: .tulis/variants.yaml already has the ID "x". Rename or remove that entry first.',
    );
    expect(variantsRefusedMessage("It is a link.")).toBe(
      "Not saved: can't change .tulis/variants.yaml (It is a link).",
    );
    expect(variantsNoneMessage()).toBe("No word pairs to suggest.");
    expect(variantsNotLookedMessage()).toBe(
      "No word pairs yet. Run tulis index first.",
    );
  });

  it("keeps escapes, bidi controls and line breaks out of every value", () => {
    const hostile = `x${ESC}[31m${BIDI}${NEWLINE}y`;
    const group: PendingGroup = {
      id: hostile,
      words: [hostile, hostile],
      templates: {
        templatePairs: 1,
        docs: 1,
        examples: [{ first: hostile, second: hostile }],
      },
      history: {
        directions: [],
        commits: 1,
        examples: [{ commit: hostile, path: hostile, line: 3 }],
      },
    };
    const texts = [
      [variantsUnknownIdMessage(hostile)],
      [variantsRefusedMessage(hostile)],
      [variantsAlreadyRejectedMessage([hostile, hostile])],
      [variantsIdTakenMessage(hostile)],
      variantsAcceptedLines(group, [
        { ...SEED, id: hostile, noun: hostile, verb: hostile },
      ]),
      variantsRejectedLines(group),
      variantsReviewPairLines(group, 1, 2),
      variantsListLines([group], 0),
    ];
    for (const line of texts.flat()) {
      expect(line).not.toContain(ESC);
      expect(line).not.toContain(BIDI);
      expect(line).not.toContain(NEWLINE);
    }
  });
});
