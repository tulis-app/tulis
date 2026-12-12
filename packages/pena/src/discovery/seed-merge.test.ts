import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { SeedListError, parseSeedGroups } from "../terms/seed-groups.js";
import { mergeIntoSeeds } from "./seed-merge.js";
import type {
  ProposedGroup,
  ReviewDecision,
  ReviewDecisions,
} from "./review-types.js";

// The shipped seed list grows over time, so most tests merge into this fixed
// empty list. A Windows checkout may give the shipped file CRLF line endings;
// the expected texts below use LF (the CRLF case has its own test).
const EMPTY_SEEDS = [
  "# Variant groups shipped with Pena. Same format as a team's .tulis/variants.yaml.",
  "version: 1",
  "groups: []",
  "",
].join("\n");

const REAL_SEEDS = readFileSync(
  new URL("../../seeds/variants.yaml", import.meta.url),
  "utf8",
).replaceAll("\r\n", "\n");

const SIGN_IN: ProposedGroup = {
  id: "sign-in",
  kind: "synonym",
  variants: ["sign in", "log in"],
};
const SET_UP: ProposedGroup = {
  id: "set-up",
  kind: "verb-noun",
  noun: "setup",
  verb: "set up",
};

function candidate(
  group: ProposedGroup,
  decision: ReviewDecision | undefined,
  key = group.id,
) {
  return { key, decision, group };
}

function decisions(
  candidates: ReturnType<typeof candidate>[],
  added: ProposedGroup[] = [],
): ReviewDecisions {
  return { candidates, added };
}

const WITH_GROUP = `# Seeds.
version: 1
groups:
  # The first group.
  - id: e-mail
    kind: synonym
    variants: ["email", "e-mail"] # both
# End.
`;

describe("mergeIntoSeeds", () => {
  it("fills an empty seed list with a synonym and a verb-noun group", () => {
    const result = mergeIntoSeeds(
      EMPTY_SEEDS,
      decisions([candidate(SIGN_IN, "accept"), candidate(SET_UP, "accept")]),
    );
    expect(result.text).toBe(
      [
        "# Variant groups shipped with Pena. Same format as a team's .tulis/variants.yaml.",
        "version: 1",
        "groups:",
        "  - id: sign-in",
        "    kind: synonym",
        '    variants: ["sign in", "log in"]',
        "  - id: set-up",
        "    kind: verb-noun",
        '    noun: "setup"',
        '    verb: "set up"',
        "",
      ].join("\n"),
    );
    expect(result.added).toEqual(["sign-in", "set-up"]);
    expect(result.skipped).toEqual([]);
  });

  it("loads the result with the right groups", () => {
    const result = mergeIntoSeeds(
      EMPTY_SEEDS,
      decisions([candidate(SIGN_IN, "accept"), candidate(SET_UP, "accept")]),
    );
    expect(parseSeedGroups(result.text)).toEqual([
      { ...SIGN_IN, source: "seed" },
      { ...SET_UP, source: "seed" },
    ]);
  });

  it("keeps comments and existing groups", () => {
    const result = mergeIntoSeeds(
      WITH_GROUP,
      decisions([candidate(SIGN_IN, "accept")]),
    );
    expect(result.text).toContain("# Seeds.\n");
    expect(result.text).toContain(
      '  # The first group.\n  - id: e-mail\n    kind: synonym\n    variants: ["email", "e-mail"] # both\n',
    );
    expect(result.text).toContain("# End.");
    const groups = parseSeedGroups(result.text);
    expect(groups.map((group) => group.id)).toEqual(["e-mail", "sign-in"]);
  });

  it("keeps CRLF line endings", () => {
    const crlf = WITH_GROUP.replaceAll("\n", "\r\n");
    const result = mergeIntoSeeds(
      crlf,
      decisions([candidate(SIGN_IN, "accept")]),
    );
    expect(result.text).toContain("sign-in");
    expect(result.text.replaceAll("\r\n", "")).not.toContain("\n");
    expect(result.text.startsWith("# Seeds.\r\nversion: 1\r\n")).toBe(true);
  });

  it("adds accepted candidates only", () => {
    const result = mergeIntoSeeds(
      EMPTY_SEEDS,
      decisions([
        candidate(SIGN_IN, "reject"),
        candidate(SET_UP, undefined),
        candidate(
          { id: "e-mail", kind: "synonym", variants: ["email", "e-mail"] },
          "accept",
        ),
      ]),
    );
    expect(result.added).toEqual(["e-mail"]);
    expect(result.text).not.toContain("sign-in");
    expect(result.text).not.toContain("set-up");
  });

  it("adds added groups after the candidates", () => {
    const result = mergeIntoSeeds(
      EMPTY_SEEDS,
      decisions([candidate(SET_UP, "accept")], [SIGN_IN]),
    );
    expect(result.added).toEqual(["set-up", "sign-in"]);
  });

  it("skips a group with the id of a seed group, and one added twice", () => {
    const sameId: ProposedGroup = {
      id: "e-mail",
      kind: "synonym",
      variants: ["mail", "post"],
    };
    const result = mergeIntoSeeds(
      WITH_GROUP,
      decisions(
        [candidate(sameId, "accept"), candidate(SIGN_IN, "accept")],
        [{ ...SET_UP, id: "sign-in" }],
      ),
    );
    expect(result.added).toEqual(["sign-in"]);
    expect(result.skipped).toEqual([
      { id: "e-mail", reason: "same-id" },
      { id: "sign-in", reason: "same-id" },
    ]);
  });

  it("checks the id before the words", () => {
    const result = mergeIntoSeeds(
      WITH_GROUP,
      decisions([
        candidate(
          { id: "e-mail", kind: "synonym", variants: ["email", "e-mail"] },
          "accept",
        ),
      ]),
    );
    expect(result.skipped).toEqual([{ id: "e-mail", reason: "same-id" }]);
  });

  it("skips the same words in another order and letter case", () => {
    const reordered: ProposedGroup = {
      id: "mail",
      kind: "synonym",
      variants: ["E-Mail", "EMAIL"],
    };
    const again: ProposedGroup = {
      id: "login",
      kind: "synonym",
      variants: ["Log In", "sign in"],
    };
    const result = mergeIntoSeeds(
      WITH_GROUP,
      decisions([
        candidate(reordered, "accept"),
        candidate(SIGN_IN, "accept"),
        candidate(again, "accept"),
      ]),
    );
    expect(result.added).toEqual(["sign-in"]);
    expect(result.skipped).toEqual([
      { id: "mail", reason: "same-words" },
      { id: "login", reason: "same-words" },
    ]);
  });

  it("compares verb-noun words as a pair", () => {
    const result = mergeIntoSeeds(
      EMPTY_SEEDS,
      decisions([
        candidate(SET_UP, "accept"),
        candidate(
          { id: "setup-2", kind: "verb-noun", noun: "Set Up", verb: "setup" },
          "accept",
        ),
      ]),
    );
    expect(result.skipped).toEqual([{ id: "setup-2", reason: "same-words" }]);
  });

  it("returns the same text when nothing is added", () => {
    const rejectedOnly = mergeIntoSeeds(
      WITH_GROUP,
      decisions([candidate(SIGN_IN, "reject")]),
    );
    expect(rejectedOnly.text).toBe(WITH_GROUP);
    expect(rejectedOnly.added).toEqual([]);
    const skippedOnly = mergeIntoSeeds(
      WITH_GROUP,
      decisions([candidate({ ...SIGN_IN, id: "e-mail" }, "accept")]),
    );
    expect(skippedOnly.text).toBe(WITH_GROUP);
    expect(mergeIntoSeeds(REAL_SEEDS, decisions([])).text).toBe(REAL_SEEDS);
  });

  it("adds one group to the shipped list and keeps it valid", () => {
    const before = parseSeedGroups(REAL_SEEDS);
    const fresh: ProposedGroup = {
      id: "zz-test-group",
      kind: "synonym",
      variants: ["zzq alpha", "zzq beta"],
    };
    const result = mergeIntoSeeds(
      REAL_SEEDS,
      decisions([candidate(fresh, "accept")]),
    );
    expect(result.added).toEqual(["zz-test-group"]);
    expect(result.text.startsWith(REAL_SEEDS.trimEnd())).toBe(true);
    const after = parseSeedGroups(result.text);
    expect(after).toHaveLength(before.length + 1);
    expect(after.at(-1)).toEqual({ ...fresh, source: "seed" });
  });

  it("throws SeedListError for a broken seed file", () => {
    expect(() =>
      mergeIntoSeeds("version: 2\ngroups: []\n", decisions([])),
    ).toThrow(SeedListError);
    expect(() => mergeIntoSeeds("a: [", decisions([]))).toThrow(SeedListError);
  });
});
