import type { CheckVerdict } from "@tulis/pena";
import { describe, expect, it } from "vitest";
import {
  githubCheckMessage,
  githubRewriteMessage,
  githubSummaryMessage,
  githubTitleMessage,
} from "./github-messages.js";

function verdict(
  dimension: string,
  values: readonly (readonly [string, number])[],
  extra: {
    readonly docType?: string;
    readonly teamChoice?: string;
  } = {},
): CheckVerdict {
  return {
    dimension,
    scope:
      extra.docType === undefined
        ? { kind: "repo", reason: "no-doc-type" }
        : { kind: "doc-type", docType: extra.docType },
    decision: {
      dimension,
      winner: values[0]?.[0],
      values: values.map(([value, docs]) => ({
        value,
        observations: docs,
        docs,
        share: 0.5,
        evidence: [],
        spelling: undefined,
      })),
      docs: values.reduce((sum, [, docs]) => sum + docs, 0),
      otherValues: 0,
      status: "convention",
      totalObservations: 34,
      otherObservations: 0,
    },
    ...(extra.teamChoice === undefined ? {} : { teamChoice: extra.teamChoice }),
  };
}

const TERM = "term.sign-in";
const CASE = "heading.case.h2plus";

function word(
  values: readonly (readonly [string, number])[],
  extra: { readonly docType?: string; readonly teamChoice?: string } = {},
): string {
  return githubCheckMessage(TERM, "log in", verdict(TERM, values, extra));
}

describe("githubCheckMessage", () => {
  it("gives the house style and how many docs follow it", () => {
    expect(
      word([
        ["log in", 34],
        ["login", 6],
      ]),
    ).toBe('House style: "log in" (34 of 40 docs)');
    expect(word([["log in", 1]])).toBe('House style: "log in" (1 of 1 doc)');
  });

  it("counts none when no doc writes the house style", () => {
    expect(word([["login", 6]])).toBe('House style: "log in" (0 of 6 docs)');
  });

  it("names the doc type the counts came from", () => {
    expect(word([["log in", 34]], { docType: "guide" })).toBe(
      'House style: "log in" (34 of 34 "guide" docs)',
    );
    expect(word([["log in", 1]], { docType: "guide" })).toBe(
      'House style: "log in" (1 of 1 "guide" doc)',
    );
  });

  it("says the team chose the term", () => {
    expect(word([["login", 6]], { teamChoice: "log in" })).toBe(
      'House style: "log in" (chosen by your team)',
    );
  });

  it("gives other checks their plain values", () => {
    expect(
      githubCheckMessage(
        CASE,
        "sentence",
        verdict(CASE, [
          ["sentence", 34],
          ["title", 6],
        ]),
      ),
    ).toBe("House style: Sentence case (34 of 40 docs)");
  });

  it("keeps doc text safe", () => {
    const hostile = `a${String.fromCodePoint(0x1b)}\nb`;
    const message = githubCheckMessage(
      TERM,
      hostile,
      verdict(TERM, [[hostile, 2]], { docType: hostile }),
    );
    expect(message).toBe('House style: "a??b" (2 of 2 "a??b" docs)');
  });
});

describe("the other note wording", () => {
  it("gives the suggested sentence and its docs", () => {
    expect(githubRewriteMessage("To begin, log in.", 12)).toBe(
      "House style: To begin, log in. (12 docs)",
    );
    expect(githubRewriteMessage("a\nb", 1)).toBe("House style: a?b (1 doc)");
  });

  it("gives a long suggested sentence in full", () => {
    const sentence = "word ".repeat(50).trim();
    expect(githubRewriteMessage(sentence, 2)).toBe(
      `House style: ${sentence} (2 docs)`,
    );
  });

  it("titles a note with the check name and ID, made safe", () => {
    expect(githubTitleMessage(TERM)).toBe(
      "Tulis: Wording: Sign in (term.sign-in)",
    );
    expect(githubTitleMessage("template.rewrite")).toBe(
      "Tulis: Common sentence pattern (template.rewrite)",
    );
    expect(githubTitleMessage(`term.${String.fromCodePoint(0x1b)}b`)).toBe(
      "Tulis: Wording: ?b (term.?b)",
    );
  });

  it("adds GitHub's limit to the summary only when over it", () => {
    const counts = { checked: 1, notChecked: 0, strong: 8, hints: 2 };
    expect(githubSummaryMessage(counts, false)).toBe(
      "1 page: 1 checked, 10 flags (8 strong, 2 hints)",
    );
    expect(githubSummaryMessage(counts, true)).toBe(
      "1 page: 1 checked, 10 flags (8 strong, 2 hints). GitHub may show only the first 10 of each kind on the pull request.",
    );
    expect(
      githubSummaryMessage(
        { checked: 0, notChecked: 2, strong: 0, hints: 0 },
        false,
      ),
    ).toBe("2 pages: 0 checked, 2 not checked, no flags");
  });
});
