import { describe, expect, it } from "vitest";
import type { VariantGroup } from "../config/variants-types.js";
import { prepareDoc } from "../prepare/prepare-doc.js";
import { createTermMatcher } from "./term-matcher.js";
import {
  isPositionGroup,
  termPosition,
  type TermPosition,
} from "./term-position.js";

function synonym(id: string, variants: readonly string[]): VariantGroup {
  return { id, kind: "synonym", variants, source: "seed" };
}

const HOWTO = ["how-to", "how to"];
const DATE_RANGE = ["date-range", "date range"];
const READ_ONLY = ["read-only", "read only", "readonly"];
const SIGN_IN = ["sign-in", "sign in"];

/** Position of the first match of `variants` in `text`, through the real tagger. */
function positionOf(
  text: string,
  variants: readonly string[],
): TermPosition | undefined {
  const doc = prepareDoc(text, "markdown");
  if (doc.kind !== "prepared") {
    throw new Error("expected a prepared doc");
  }
  const sentence = doc.blocks[0]?.sentences[0];
  if (sentence === undefined) {
    throw new Error("expected a sentence");
  }
  const matcher = createTermMatcher(
    variants.map((variant) => ({ text: variant, group: 0 })),
  );
  const match = matcher.find(sentence, doc.parsed.source)[0];
  if (match === undefined) {
    throw new Error("expected a match");
  }
  const tokens = sentence.tokens;
  const first = tokens.findIndex(
    (token) => token.source.start === match.range.start,
  );
  const last = tokens.findIndex(
    (token) => token.source.end === match.range.end,
  );
  return termPosition(tokens, first, last);
}

describe("isPositionGroup", () => {
  it.each([
    ["how-to / how to", HOWTO],
    [
      "dropdown / drop-down / drop down",
      ["dropdown", "drop-down", "drop down"],
    ],
    ["open source / open-source", ["open source", "open-source"]],
    ["read-only / read only / readonly", READ_ONLY],
  ])("is true for %s", (_name, variants) => {
    expect(isPositionGroup(synonym("g", variants))).toBe(true);
  });

  it.each([
    ["re-run / rerun", ["re-run", "rerun"]],
    ["recreate / re-create", ["recreate", "re-create"]],
    ["email / e-mail", ["email", "e-mail"]],
    ["username / user name", ["username", "user name"]],
    ["hyphen with no space twin", ["how-to", "howto"]],
    ["two hyphens, one space", ["a-b-c", "a b-c"]],
  ])("is false for %s", (_name, variants) => {
    expect(isPositionGroup(synonym("g", variants))).toBe(false);
  });

  it("is false for a verb-noun group", () => {
    expect(
      isPositionGroup({
        id: "signin",
        kind: "verb-noun",
        noun: "sign-in",
        verb: "sign in",
        source: "seed",
      }),
    ).toBe(false);
  });
});

describe("termPosition", () => {
  it.each<[string, string, readonly string[], TermPosition | undefined]>([
    ["See the how-to guides for details.", "how-to", HOWTO, "before-noun"],
    [
      "For detailed documentation and how-to guides related to data sources, refer to the docs.",
      "how-to",
      HOWTO,
      "before-noun",
    ],
    ["Learn how to structure a thread.", "how to", HOWTO, "elsewhere"],
    ["Read the how to.", "how to", HOWTO, "elsewhere"],
    ["Learn How To structure a thread.", "How To", HOWTO, "elsewhere"],
    ["See the how-to complete guides.", "how-to", HOWTO, "before-noun"],
    ["See the how-to {{name}} page.", "how-to", HOWTO, "before-noun"],
    ["Read the how-to", "how-to", HOWTO, "elsewhere"],
    ["Give the date-range guidance.", "date-range", DATE_RANGE, "before-noun"],
    ["Give the date range guidance.", "date range", DATE_RANGE, "before-noun"],
    [
      "Grant read-only access to the folder.",
      "read-only",
      READ_ONLY,
      "before-noun",
    ],
    [
      "The folder is read-only by default.",
      "read-only",
      READ_ONLY,
      "elsewhere",
    ],
    [
      "Use more sign-in and account-management work.",
      "sign-in",
      SIGN_IN,
      undefined,
    ],
    [
      "Use more sign in or account management work.",
      "sign in",
      SIGN_IN,
      undefined,
    ],
  ])("%s", (text, _matched, variants, expected) => {
    expect(positionOf(text, variants)).toBe(expected);
  });

  it("gives the same answer for every spelling of one sentence", () => {
    expect(positionOf("Grant readonly access to all.", READ_ONLY)).toBe(
      "before-noun",
    );
    expect(positionOf("Grant read only access to all.", READ_ONLY)).toBe(
      "before-noun",
    );
  });

  it("reads a match at the start of the sentence", () => {
    expect(positionOf("How-to guides are listed below.", HOWTO)).toBe(
      "before-noun",
    );
  });

  it("returns undefined for indexes that are not tokens", () => {
    const doc = prepareDoc("See the how-to guides.", "markdown");
    if (doc.kind !== "prepared") {
      throw new Error("expected a prepared doc");
    }
    const tokens = doc.blocks[0]?.sentences[0]?.tokens ?? [];
    expect(termPosition(tokens, 99, 99)).toBe(undefined);
    expect(termPosition(tokens, 3, 2)).toBe(undefined);
  });
});
