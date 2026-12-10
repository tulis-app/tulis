import { describe, expect, it } from "vitest";
import {
  flagKey,
  lineLink,
  pickFlags,
  type FlagKeyParts,
} from "./pick-flags.ts";
import type { SampleFlag } from "./precision-types.ts";

const PARTS: FlagKeyParts = {
  corpus: "gitlab",
  file: "doc/a.md",
  checkId: "heading.case.h2plus",
  startLine: 5,
  startCol: 1,
  endLine: 5,
  endCol: 20,
  found: "title",
};

// Worked out separately with node:crypto, so a change to the recipe shows up.
const EXPECTED_KEY = "4d7b1fb1fa21f3e1";

function flag(key: string): SampleFlag {
  return {
    key,
    corpus: "c",
    file: "a.md",
    line: 1,
    checkId: "x",
    name: "X",
    lineText: "",
    found: "a",
    expected: "b",
    counts: [],
    examples: [],
    link: "",
  };
}

describe("flagKey", () => {
  it("is 16 lowercase hex characters and stable", () => {
    expect(flagKey(PARTS)).toBe(EXPECTED_KEY);
    expect(flagKey({ ...PARTS })).toBe(EXPECTED_KEY);
    expect(EXPECTED_KEY).toMatch(/^[0-9a-f]{16}$/);
  });

  it.each<Partial<FlagKeyParts>>([
    { corpus: "other" },
    { file: "doc/b.md" },
    { checkId: "heading.case.h1" },
    { startLine: 6 },
    { startCol: 2 },
    { endLine: 6 },
    { endCol: 21 },
    { found: "Title" },
  ])("changes when a part changes: %j", (change) => {
    expect(flagKey({ ...PARTS, ...change })).not.toBe(flagKey(PARTS));
  });
});

describe("pickFlags", () => {
  const flags = ["d4", "a1", "c3", "b2", "e5"].map(flag);

  it("takes the lowest keys, sorted by key", () => {
    expect(pickFlags(flags, 3).map((f) => f.key)).toEqual(["a1", "b2", "c3"]);
  });

  it("gives the same result in any input order", () => {
    const reversed = [...flags].reverse();
    expect(pickFlags(reversed, 3)).toEqual(pickFlags(flags, 3));
  });

  it("handles count 0, a negative count and a count above the total", () => {
    expect(pickFlags(flags, 0)).toEqual([]);
    expect(pickFlags(flags, -2)).toEqual([]);
    expect(pickFlags(flags, 99).map((f) => f.key)).toEqual([
      "a1",
      "b2",
      "c3",
      "d4",
      "e5",
    ]);
  });

  it("counts duplicate keys once", () => {
    const doubled = [...flags, flag("a1"), flag("b2")];
    expect(pickFlags(doubled, 3).map((f) => f.key)).toEqual(["a1", "b2", "c3"]);
  });
});

const COMMIT = "0123456789abcdef0123456789abcdef01234567";

describe("lineLink", () => {
  it("builds a GitHub link", () => {
    expect(
      lineLink("https://github.com/kubernetes/website", COMMIT, "a/b.md", 12),
    ).toBe(
      `https://github.com/kubernetes/website/blob/${COMMIT}/a/b.md?plain=1#L12`,
    );
  });

  it("builds a GitLab link, with a subgroup", () => {
    expect(
      lineLink(
        "https://gitlab.com/gitlab-org/sub/gitlab",
        COMMIT,
        "doc/a.md",
        3,
      ),
    ).toBe(
      `https://gitlab.com/gitlab-org/sub/gitlab/-/blob/${COMMIT}/doc/a.md?plain=1#L3`,
    );
  });

  it("strips .git", () => {
    expect(lineLink("https://github.com/o/r.git", COMMIT, "a.md", 1)).toBe(
      `https://github.com/o/r/blob/${COMMIT}/a.md?plain=1#L1`,
    );
    expect(lineLink("https://gitlab.com/g/p.git", COMMIT, "a.md", 1)).toBe(
      `https://gitlab.com/g/p/-/blob/${COMMIT}/a.md?plain=1#L1`,
    );
  });

  it("encodes each path segment but keeps the slashes", () => {
    expect(
      lineLink("https://github.com/o/r", COMMIT, "my docs/a#1 b.md", 4),
    ).toBe(
      `https://github.com/o/r/blob/${COMMIT}/my%20docs/a%231%20b.md?plain=1#L4`,
    );
  });

  it.each([
    "http://github.com/o/r",
    "https://example.com/o/r",
    "https://github.com/o",
    "https://github.com/o/r/extra",
    "https://github.com/o/../r",
    "https://github.com/o/r?x=1",
    "https://gitlab.com/solo",
    "https://github.com.evil.com/o/r",
    "",
  ])("refuses the URL %j", (url) => {
    expect(() => lineLink(url, COMMIT, "a.md", 1)).toThrow(
      "not a GitHub or GitLab project",
    );
  });

  it.each(["abc", COMMIT.toUpperCase(), `${COMMIT}0`, ""])(
    "refuses the commit %j",
    (commit) => {
      expect(() =>
        lineLink("https://github.com/o/r", commit, "a.md", 1),
      ).toThrow("40-character");
    },
  );

  it.each([0, -1, 1.5, Number.NaN])("refuses the line %j", (line) => {
    expect(() =>
      lineLink("https://github.com/o/r", COMMIT, "a.md", line),
    ).toThrow("positive whole number");
  });
});
