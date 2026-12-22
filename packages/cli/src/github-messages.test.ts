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
  return githubCheckMessage(
    TERM,
    "login",
    "log in",
    verdict(TERM, values, extra),
  );
}

describe("githubCheckMessage", () => {
  it("counts the docs for the house style, then for this page", () => {
    expect(
      word([
        ["log in", 34],
        ["login", 6],
      ]),
    ).toBe('34 docs write "log in", 6 write "login"');
    expect(
      word([
        ["log in", 1],
        ["login", 1],
      ]),
    ).toBe('1 doc writes "log in", 1 writes "login"');
  });

  it("says what this page writes when no doc writes it", () => {
    expect(word([["log in", 34]])).toBe(
      '34 docs write "log in". This page writes "login"',
    );
  });

  it("names the doc type the counts came from", () => {
    expect(word([["log in", 34]], { docType: "guide" })).toBe(
      '34 "guide" docs write "log in". This page writes "login"',
    );
    expect(word([["log in", 1]], { docType: "guide" })).toBe(
      '1 "guide" doc writes "log in". This page writes "login"',
    );
  });

  it("says the team chose the term", () => {
    expect(word([["login", 6]], { teamChoice: "log in" })).toBe(
      'Your team chose "log in". This page writes "login"',
    );
  });

  it("says use for other checks, with their plain values", () => {
    const say = (values: readonly (readonly [string, number])[]): string =>
      githubCheckMessage(CASE, "title", "sentence", verdict(CASE, values));
    expect(
      say([
        ["sentence", 34],
        ["title", 6],
      ]),
    ).toBe("34 docs use Sentence case, 6 use Title case");
    expect(say([["sentence", 1]])).toBe(
      "1 doc uses Sentence case. This page uses Title case",
    );
  });

  it("keeps doc text safe", () => {
    const hostile = `a${String.fromCodePoint(0x1b)}\nb`;
    const message = githubCheckMessage(
      TERM,
      hostile,
      hostile,
      verdict(TERM, [[hostile, 2]], { docType: hostile }),
    );
    expect(message).toContain('"a??b"');
    expect(message).not.toContain("\n");
  });
});

describe("the other note wording", () => {
  it("gives the suggested sentence and its docs", () => {
    expect(githubRewriteMessage("To begin, log in.", 12)).toBe(
      '12 of your docs write this kind of sentence this way: "To begin, log in."',
    );
    expect(githubRewriteMessage("a\nb", 1)).toBe(
      '1 of your docs writes this kind of sentence this way: "a?b"',
    );
  });

  it("gives a long suggested sentence in full", () => {
    const sentence = "word ".repeat(50).trim();
    expect(githubRewriteMessage(sentence, 2)).toContain(`"${sentence}"`);
  });

  it("titles a note with the check name, made safe", () => {
    expect(githubTitleMessage(TERM)).toBe("Tulis term.sign-in");
    expect(githubTitleMessage(`a${String.fromCodePoint(0x1b)}b`)).toBe(
      "Tulis a?b",
    );
  });

  it("adds GitHub's limit to the summary only when over it", () => {
    expect(githubSummaryMessage(2, 3, 0, false)).toBe(
      "Tulis checked 2 pages and found 3 places that differ from your house style.",
    );
    expect(githubSummaryMessage(1, 11, 1, true)).toBe(
      "Tulis checked 1 page and found 11 places that differ from your house style. 1 page wasn't checked. GitHub may show only the first 10 of each kind on the pull request.",
    );
    expect(githubSummaryMessage(0, 0, 2, false)).toBe(
      "Tulis checked no pages. 2 pages weren't checked.",
    );
  });
});
