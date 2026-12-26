import { describe, expect, it } from "vitest";
import {
  DISMISS_BUTTON,
  PAIR_ANSWERS,
  PAIR_QUESTION_HEADING,
  answerProblem,
  answersSummary,
  dismissProblem,
  dismissedMessage,
  pairAbout,
  pairExample,
  pairListHeading,
  pairWords,
  saveFailedLine,
} from "./team-text.js";
import type { FolderProblem } from "./worker/messages.js";
import type { WordPair } from "./worker/team-messages.js";

function pair(
  sentences: [number, number] | undefined,
  edits: number | undefined,
): WordPair {
  return {
    id: "click",
    words: ["click", "select"],
    sentences: sentences && {
      count: sentences[0],
      docs: sentences[1],
      example: undefined,
    },
    edits,
  };
}

function failed(problem: FolderProblem) {
  return { kind: "failed", problem, errorName: undefined } as const;
}

describe("the words about word pairs", () => {
  it("are as written", () => {
    expect([DISMISS_BUTTON, PAIR_QUESTION_HEADING, PAIR_ANSWERS]).toEqual([
      "Dismiss",
      "Same meaning in your docs?",
      { yes: "Yes", no: "No", later: "Not now" },
    ]);
    expect(pairListHeading(7)).toBe("Suggested word pairs (7)");
    expect(pairListHeading(1_200)).toBe("Suggested word pairs (1,200)");
    expect(pairWords(["click", "select"])).toBe("click, select");
    expect(pairExample("Click the {UI} tab.")).toBe('"Click the {UI} tab."');
  });

  it("say what was seen of a pair", () => {
    expect(pairAbout(pair([3, 10], undefined))).toBe("3 sentences, 10 pages");
    expect(pairAbout(pair(undefined, 6))).toBe("6 edits");
    expect(pairAbout(pair([3, 10], 6))).toBe("3 sentences, 10 pages, 6 edits");
    expect(pairAbout(pair([1, 1], 1))).toBe("1 sentence, 1 page, 1 edit");
    expect(pairAbout(pair([1_000, 2_000], 3_000))).toBe(
      "1,000 sentences, 2,000 pages, 3,000 edits",
    );
    expect(pairAbout(pair(undefined, undefined))).toBe("");
  });
});

describe("the words after a dismissal", () => {
  it("say what was hidden and when the team hides it", () => {
    const share = "Commit .tulis/decisions to share.";
    expect(dismissedMessage(2, 1, 5)).toBe(
      `Dismissed 2 flags (team: 1 of 5). ${share}`,
    );
    expect(dismissedMessage(1, 4, 5)).toBe(
      `Dismissed 1 flag (team: 4 of 5). ${share}`,
    );
    expect(dismissedMessage(2, 5, 5)).toBe(
      `Dismissed 2 flags, now hidden. ${share}`,
    );
    expect(dismissedMessage(0, 1, 5)).toBe(
      `Dismissed (team: 1 of 5). ${share}`,
    );
    expect(dismissedMessage(0, 6, 5)).toBe(`Dismissed, now hidden. ${share}`);
    expect(dismissedMessage(1_000, 1_001, 2_000)).toBe(
      `Dismissed 1,000 flags (team: 1,001 of 2,000). ${share}`,
    );
  });

  it("say why nothing was saved", () => {
    expect(
      (["no-writer-name", "team-choice", "refused", "unsure"] as const).map(
        (kind) => dismissProblem({ kind }),
      ),
    ).toEqual([
      'Not saved: your git user name isn\'t set. Run git config --global user.name "Your Name".',
      "Not dismissed: your team chose this term.",
      "Not saved: can't change your file in .tulis/decisions. Check it for mistakes.",
      "Couldn't tell if this was saved. Check .tulis/decisions.",
    ]);
  });
});

describe("the words about an answer that was not saved", () => {
  it("say why", () => {
    expect(
      (["gone", "id-taken", "refused", "unsure"] as const).map((kind) =>
        answerProblem({ kind }),
      ),
    ).toEqual([
      "Not saved: this word pair is no longer suggested.",
      "Not saved: .tulis/variants.yaml already has a group with this ID. Rename or remove it first.",
      "Not saved: can't change .tulis/variants.yaml. Check it for mistakes.",
      "Couldn't tell if this was saved. Check .tulis/variants.yaml.",
    ]);
  });

  it.each([
    [
      "team-file",
      'Not saved: a file in .tulis needs fixing. Run "tulis index" in a terminal to see what\'s wrong.',
    ],
    ["not-a-repo", "Not saved: this folder isn't a git repo."],
    [
      "no-git",
      "Not saved: Tulis needs Git 2.25 or later and couldn't use one.",
    ],
    ["no-prod-branch", "Not saved: something went wrong. See the Tulis log."],
    ["folder-gone", "Not saved: this folder was moved or deleted."],
    ["no-branches", "Not saved: something went wrong. See the Tulis log."],
    ["other", "Not saved: something went wrong. See the Tulis log."],
  ] as const)("say the same for both on %s", (problem, words) => {
    expect(dismissProblem(failed(problem))).toBe(words);
    expect(answerProblem(failed(problem))).toBe(words);
  });
});

describe("the summary of answers", () => {
  it("leaves out what is 0, and speaks of reading only after a yes", () => {
    expect(answersSummary(1, 2, [])).toBe(
      "1 word pair added, 2 rejected. Commit .tulis/variants.yaml to share. Reading your docs again.",
    );
    expect(answersSummary(0, 2, [])).toBe(
      "2 word pairs rejected. Commit .tulis/variants.yaml to share.",
    );
    expect(answersSummary(0, 1, [])).toBe(
      "1 word pair rejected. Commit .tulis/variants.yaml to share.",
    );
    expect(answersSummary(1_000, 0, [])).toBe(
      "1,000 word pairs added. Commit .tulis/variants.yaml to share. Reading your docs again.",
    );
  });

  it("names each built-in group switched off", () => {
    expect(
      answersSummary(2, 0, [
        { id: "log-in", words: ["log in", "login"] },
        { id: "e-mail", words: ["email", "e-mail"] },
      ]),
    ).toBe(
      '2 word pairs added. This switches off the built-in group "log-in" (log in, login). This switches off the built-in group "e-mail" (email, e-mail). Commit .tulis/variants.yaml to share. Reading your docs again.',
    );
  });
});

describe("the log line for a save that failed", () => {
  it("names the folder, what was saved and the kind of error", () => {
    expect(saveFailedLine("docs", "a dismissal", "TypeError")).toBe(
      "docs: couldn't save a dismissal (TypeError).",
    );
    expect(saveFailedLine("docs", "a word pair answer", undefined)).toBe(
      "docs: couldn't save a word pair answer.",
    );
  });

  it("keeps the folder's name to one line", () => {
    const name = `a${String.fromCodePoint(10)}b${String.fromCodePoint(0x202e)}`;
    expect(saveFailedLine(name, "a dismissal", undefined)).toBe(
      "a b: couldn't save a dismissal.",
    );
  });
});
