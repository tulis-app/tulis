import { describe, expect, it } from "vitest";
import { flagOf, rewriteOf, wordFlag } from "../test-support/fix-fixtures.js";
import type { CheckFlag, CheckVerdict } from "./check-model.js";
import {
  ALL_DOC_TYPES_NOTE,
  TEAM_CHOICE_NOTE,
  checkDocsMessage,
  checkSentenceText,
  checkUsedInMessage,
  describeFlag,
  plainCheckName,
  safeValueText,
  usesAllDocTypes,
} from "./flag-text.js";

const ESC = String.fromCodePoint(0x1b);
const BIDI = String.fromCodePoint(0x202e);
const HOSTILE = `a${ESC}[31m${BIDI}b`;
const SAFE = "a?[31m?b";

/** A flag for "login" where 4 of 5 docs write "log in". */
function loginFlag(verdict: Partial<CheckVerdict> = {}): CheckFlag {
  const base = flagOf("term.log-in.verb", "login", "log in", 0, 5);
  return {
    ...base,
    verdict: {
      ...base.verdict,
      decision: {
        ...base.verdict.decision,
        docs: 5,
        values: [
          {
            value: "log in",
            observations: 4,
            docs: 4,
            share: 0.8,
            evidence: [],
            spelling: undefined,
          },
        ],
      },
      ...verdict,
    },
  };
}

describe("flag wording", () => {
  it("names checks: terms get a Wording prefix", () => {
    expect(plainCheckName("term.sign-in")).toBe("Wording: Sign in");
    expect(plainCheckName("term.sign-in.verb")).toBe("Wording: Sign in (verb)");
    expect(plainCheckName("term.how-to.before-noun")).toBe(
      "Wording: How to (before a noun)",
    );
    expect(plainCheckName("term.how-to.elsewhere")).toBe(
      "Wording: How to (elsewhere)",
    );
    expect(plainCheckName("heading.case.h1")).toBe("Page title case");
  });

  it("names the sentence pattern check", () => {
    expect(plainCheckName("template.rewrite")).toBe("Common sentence pattern");
  });

  it("keeps a sentence as written, made safe and cut at 300 characters", () => {
    const hostile = `a${ESC}[31m${String.fromCodePoint(0x202e)}b`;
    expect(checkSentenceText("a b")).toBe("a b");
    expect(checkSentenceText(hostile)).toBe("a?[31m?b");
    expect(checkSentenceText("a".repeat(400))).toBe(`${"a".repeat(300)}...`);
  });

  it("counts the docs of a suggestion, one or many", () => {
    expect(checkDocsMessage(1)).toBe("1 doc");
    expect(checkDocsMessage(40)).toBe("40 docs");
    expect(checkDocsMessage(1200)).toBe("1,200 docs");
  });

  it("says nothing about the doc type when the page has none", () => {
    const verdict: CheckVerdict = {
      dimension: "term.a",
      scope: { kind: "repo", reason: "doc-type-not-in-prod" },
      decision: {
        dimension: "term.a",
        status: "convention",
        winner: "a",
        totalObservations: 3,
        docs: 3,
        values: [
          {
            value: "a",
            observations: 3,
            docs: 3,
            share: 1,
            evidence: [],
            spelling: undefined,
          },
        ],
        otherValues: 0,
        otherObservations: 0,
      },
    };
    expect(usesAllDocTypes(verdict, undefined)).toBe(false);
    expect(usesAllDocTypes(verdict, "guides")).toBe(true);
    expect(
      usesAllDocTypes(
        {
          ...verdict,
          scope: { kind: "repo", reason: "too-few-docs-in-doc-type" },
        },
        "guides",
      ),
    ).toBe(true);
    expect(
      usesAllDocTypes(
        { ...verdict, scope: { kind: "repo", reason: "no-doc-type" } },
        "guides",
      ),
    ).toBe(false);
    expect(checkUsedInMessage(verdict, "a")).toBe("3 of 3 docs");
    expect(
      checkUsedInMessage(
        { ...verdict, scope: { kind: "doc-type", docType: "ci" } },
        "a",
      ),
    ).toBe('3 of 3 "ci" docs');
    expect(
      checkUsedInMessage(
        { ...verdict, decision: { ...verdict.decision, docs: 1 } },
        "b",
      ),
    ).toBe("0 of 1 doc");
  });

  it("puts commas in big doc counts", () => {
    const { verdict } = loginFlag();
    const [value] = verdict.decision.values;
    if (value === undefined) throw new Error("no value");
    const big: CheckVerdict = {
      ...verdict,
      decision: {
        ...verdict.decision,
        docs: 2345,
        values: [{ ...value, docs: 1234 }],
      },
    };
    expect(checkUsedInMessage(big, "log in")).toBe("1,234 of 2,345 docs");
  });

  it("quotes the docs' own words and leaves a style name as is", () => {
    expect(safeValueText("term.sign-in", "sign in")).toBe('"sign in"');
    expect(safeValueText("heading.case.h1", "sentence")).toBe("Sentence case");
  });

  it("cuts a long value at 100 characters", () => {
    expect(safeValueText("term.sign-in", "a".repeat(400))).toBe(
      `"${"a".repeat(100)}..."`,
    );
  });

  it("keeps the two notes", () => {
    expect(TEAM_CHOICE_NOTE).toBe("chosen by your team");
    expect(ALL_DOC_TYPES_NOTE).toBe("(all doc types)");
  });
});

describe("describeFlag", () => {
  it("describes a word flag", () => {
    expect(describeFlag(loginFlag(), undefined)).toEqual({
      name: "Wording: Log in (verb)",
      youWrote: '"login"',
      target: { kind: "house-style", text: '"log in"' },
      teamChoice: false,
      usedIn: { docs: "4 of 5 docs", allDocTypes: false },
    });
  });

  it("describes a style flag", () => {
    const flag = flagOf("heading.case.h1", "title", "sentence", 0, 5);
    const text = describeFlag(flag, undefined);
    expect(text.name).toBe("Page title case");
    expect(text.youWrote).toBe("Title case");
    expect(text.target).toEqual({
      kind: "house-style",
      text: "Sentence case",
    });
  });

  it("names the doc type the counts came from", () => {
    const flag = loginFlag({ scope: { kind: "doc-type", docType: "ci" } });
    expect(describeFlag(flag, "ci").usedIn).toEqual({
      docs: '4 of 5 "ci" docs',
      allDocTypes: false,
    });
  });

  it("says when a page with a doc type got counts from all docs", () => {
    const flag = loginFlag({
      scope: { kind: "repo", reason: "too-few-docs-in-doc-type" },
    });
    expect(describeFlag(flag, "ci").usedIn).toEqual({
      docs: "4 of 5 docs",
      allDocTypes: true,
    });
    // A page without a doc type has nothing to compare "all doc types" with.
    expect(describeFlag(flag, undefined).usedIn?.allDocTypes).toBe(false);
  });

  it("gives no counts when the team chose the house style", () => {
    const text = describeFlag(loginFlag({ teamChoice: "log in" }), "ci");
    expect(text.teamChoice).toBe(true);
    expect(text.usedIn).toBeUndefined();
    expect(text.target.text).toBe('"log in"');
  });

  it("describes a sentence rewrite", () => {
    const base = rewriteOf(0, 9, "Click Save.", "Click **Save**.");
    // The matched pattern and its uses are not what the writer is shown.
    const match = { ...base.match, text: "Click {UI}.", uses: 9 };
    const rewrite = { ...base, match };
    expect(describeFlag(rewrite, "ci")).toEqual({
      name: "Common sentence pattern",
      youWrote: "Click Save.",
      target: { kind: "suggestion", text: "Click **Save**." },
      teamChoice: false,
      usedIn: { docs: "5 docs", allDocTypes: false },
    });
  });

  it("makes hostile text in a word flag safe", () => {
    const base = wordFlag(0, 5, undefined, `term.${HOSTILE}`);
    const flag: CheckFlag = {
      ...base,
      observation: { ...base.observation, value: HOSTILE },
      winner: HOSTILE,
      verdict: {
        ...base.verdict,
        scope: { kind: "doc-type", docType: HOSTILE },
      },
    };
    const text = JSON.stringify(describeFlag(flag, HOSTILE));
    expect(text).not.toContain(BIDI);
    expect(text).not.toContain("\\u001b");
    expect(describeFlag(flag, HOSTILE).youWrote).toBe(`"${SAFE}"`);
    expect(describeFlag(flag, HOSTILE).target.text).toBe(`"${SAFE}"`);
    expect(describeFlag(flag, HOSTILE).usedIn?.docs).toContain(`"${SAFE}"`);
  });

  it("makes hostile text in a rewrite safe", () => {
    const rewrite = rewriteOf(0, 1, HOSTILE, `${HOSTILE}!`);
    const text = describeFlag(rewrite, undefined);
    expect(text.youWrote).toBe(SAFE);
    expect(text.target.text).toBe(`${SAFE}!`);
  });

  it("cuts both sentences of a rewrite at 300 characters", () => {
    const rewrite = rewriteOf(0, 1, "a".repeat(400), "b".repeat(400));
    const text = describeFlag(rewrite, undefined);
    expect(text.youWrote).toBe(`${"a".repeat(300)}...`);
    expect(text.target.text).toBe(`${"b".repeat(300)}...`);
  });
});
