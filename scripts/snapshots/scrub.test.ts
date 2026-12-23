import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  FINGERPRINT_LENGTH,
  fingerprint,
  scrubJson,
  uniqueKey,
} from "./scrub.ts";

const SENTENCE = "Zebra crossings are wonderful, aren't they?";

describe("fingerprint", () => {
  it("is # plus the start of the SHA-256 of the text", () => {
    // sha256("abc") = ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad
    expect(fingerprint("abc")).toBe("#ba7816bf8f01");
    expect(FINGERPRINT_LENGTH).toBe(12);
    expect(fingerprint("x")).toBe(
      `#${createHash("sha256").update("x").digest("hex").slice(0, 12)}`,
    );
  });
});

describe("scrubJson", () => {
  it("keeps numbers, booleans and null", () => {
    expect(scrubJson({ a: 1, b: true, c: null, d: 2.5 })).toEqual({
      a: 1,
      b: true,
      c: null,
      d: 2.5,
    });
  });

  it("keeps labels and fingerprints phrases", () => {
    expect(
      scrubJson({ found: "title-case-colon", expected: "See also" }),
    ).toEqual({
      found: "title-case-colon",
      expected: fingerprint("See also"),
    });
    expect(scrubJson(["yaml", "log in", "a_b.c"])).toEqual([
      "yaml",
      fingerprint("log in"),
      "a_b.c",
    ]);
  });

  it("fingerprints a label that is too long", () => {
    const long = "a".repeat(41);
    expect(scrubJson(["a".repeat(40), long])).toEqual([
      "a".repeat(40),
      fingerprint(long),
    ]);
  });

  it("keeps strings under keep-keys even when they are phrases", () => {
    const input = {
      file: "docs/My Page.md",
      checkId: "heading.case.h2plus",
      dimension: "Some Dimension",
      status: "Some Status",
      kind: "Some Kind",
      reason: "Some reason here",
      scope: "Some scope",
      linesChecked: "1 to 2",
      prodBranch: "feature/x y",
      prodRef: "origin/main x",
      prodCommit: "abc def",
      prodCommitDate: "2026-12-01T00:00:00Z",
      frontmatterKey: "Content Type",
    };
    expect(scrubJson(input)).toEqual(input);
  });

  it("keeps name only next to checkId", () => {
    expect(
      scrubJson([
        { checkId: "x.y", name: "Heading case" },
        { name: "Heading case" },
      ]),
    ).toEqual([
      { checkId: "x.y", name: "Heading case" },
      { name: fingerprint("Heading case") },
    ]);
  });

  it("fingerprints map keys and keeps label keys", () => {
    expect(
      scrubJson({ counts: { "See also": 3, "sentence-case": 5 } }),
    ).toEqual({ counts: { [fingerprint("See also")]: 3, "sentence-case": 5 } });
  });

  it("fingerprints capitalised and multi-word map keys, keeps camelCase names", () => {
    const scrubbed = scrubJson({
      schemaVersion: 1,
      counts: { "Sign in": 2, Title: 1, "log in": 3, login: 4 },
    });
    expect(scrubbed).toEqual({
      schemaVersion: 1,
      counts: {
        [fingerprint("Sign in")]: 2,
        [fingerprint("Title")]: 1,
        [fingerprint("log in")]: 3,
        login: 4,
      },
    });
  });

  it("keeps include items, but fingerprints other array items", () => {
    expect(
      scrubJson({
        include: ["docs/**/*.md"],
        other: ["docs/**/*.md"],
      }),
    ).toEqual({
      include: ["docs/**/*.md"],
      other: [fingerprint("docs/**/*.md")],
    });
  });

  it("drops tulisVersion everywhere", () => {
    expect(
      scrubJson({ tulisVersion: "1.2.3", a: { tulisVersion: "x", b: 1 } }),
    ).toEqual({ a: { b: 1 } });
  });

  it("drops elapsedMs everywhere", () => {
    expect(
      scrubJson({
        elapsedMs: 12,
        a: { elapsedMs: 3, b: 1 },
        c: [{ elapsedMs: 4, d: 2 }],
      }),
    ).toEqual({ a: { b: 1 }, c: [{ d: 2 }] });
  });

  it("walks nested arrays and objects", () => {
    const scrubbed = scrubJson({
      flags: [{ evidence: [{ file: "a.md", line: 3, text: SENTENCE }] }],
    });
    expect(scrubbed).toEqual({
      flags: [
        { evidence: [{ file: "a.md", line: 3, text: fingerprint(SENTENCE) }] },
      ],
    });
  });

  it("scrubs a top-level string", () => {
    expect(scrubJson(SENTENCE)).toBe(fingerprint(SENTENCE));
  });

  it("keeps property order", () => {
    const scrubbed = scrubJson({ zeta: 1, alpha: 2, mid: 3 });
    expect(Object.keys(scrubbed as object)).toEqual(["zeta", "alpha", "mid"]);
  });

  it("suffixes a key that is already taken", () => {
    // Two phrases cannot collide in practice (SHA-256), so test the helper.
    expect(uniqueKey(new Set(), "a")).toBe("a");
    expect(uniqueKey(new Set(["a"]), "a")).toBe("a~2");
    expect(uniqueKey(new Set(["a", "a~2"]), "a")).toBe("a~3");
  });

  it("keeps a __proto__ key as a plain own key and pollutes nothing", () => {
    // "__proto__" starts with an underscore, so it is not a label and is
    // fingerprinted. It still must land as an own property of a plain object.
    const parsed: unknown = JSON.parse('{"counts":{"__proto__":4,"a":1}}');
    const scrubbed = scrubJson(parsed) as { counts: object };
    const key = fingerprint("__proto__");
    expect(Object.keys(scrubbed.counts)).toEqual([key, "a"]);
    expect(Object.getPrototypeOf(scrubbed.counts)).toBe(Object.prototype);
    expect(Object.keys(Object.prototype)).toEqual([]);
  });

  it("writes a __proto__ output key as an own property", () => {
    // The top-level object takes the same path as nested ones.
    const scrubbed = scrubJson(JSON.parse('{"__proto__":{"x":1}}')) as object;
    expect(Object.getPrototypeOf(scrubbed)).toBe(Object.prototype);
    expect(Object.keys(scrubbed)).toEqual([fingerprint("__proto__")]);
  });

  it("leaves no input phrase in the output", () => {
    const input = {
      repo: {
        dimensions: [
          {
            dimension: "heading.case.h2plus",
            values: [
              { value: SENTENCE, evidence: [{ file: "a.md", line: 1 }] },
            ],
          },
        ],
      },
      flags: [
        {
          checkId: "heading.case.h2plus",
          name: "Heading case",
          found: SENTENCE,
          suggestion: SENTENCE,
          counts: { [SENTENCE]: 2 },
          evidence: [{ file: "a.md", line: 2, text: SENTENCE }],
        },
      ],
    };
    const text = JSON.stringify(scrubJson(input));
    expect(text).not.toContain("Zebra");
    expect(text).not.toContain("wonderful");
  });
});
