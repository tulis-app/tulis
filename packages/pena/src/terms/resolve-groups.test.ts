import { describe, expect, it } from "vitest";
import type { TeamVariants, VariantGroup } from "../config/variants-types.js";
import { resolveVariantGroups } from "./resolve-groups.js";

function syn(
  id: string,
  variants: string[],
  source: "seed" | "team" = "seed",
): VariantGroup {
  return { id, kind: "synonym", variants, source };
}

function team(groups: VariantGroup[], disabled: string[] = []): TeamVariants {
  return { groups, disabled, rejected: [], seedPreferences: [] };
}

const seeds: VariantGroup[] = [
  syn("a", ["a1", "a2"]),
  syn("b", ["b1", "b2"]),
  syn("c", ["c1", "c2"]),
];

describe("resolveVariantGroups", () => {
  it("gives the seeds when the team has nothing", () => {
    const result = resolveVariantGroups(seeds, team([]));
    expect(result.groups).toEqual(seeds);
    expect(result.unmatchedDisabled).toEqual([]);
  });

  it("replaces a seed in place with the team group", () => {
    const mine: VariantGroup = {
      id: "b",
      kind: "verb-noun",
      noun: "login",
      verb: "log in",
      source: "team",
    };
    const result = resolveVariantGroups(seeds, team([mine]));
    expect(result.groups).toEqual([seeds[0], mine, seeds[2]]);
  });

  it("drops a disabled seed", () => {
    const result = resolveVariantGroups(seeds, team([], ["b"]));
    expect(result.groups.map((g) => g.id)).toEqual(["a", "c"]);
    expect(result.unmatchedDisabled).toEqual([]);
  });

  it("puts new team groups after the seeds in file order", () => {
    const x = syn("x", ["x1", "x2"], "team");
    const y = syn("y", ["y1", "y2"], "team");
    const result = resolveVariantGroups(seeds, team([x, y]));
    expect(result.groups.map((g) => g.id)).toEqual(["a", "b", "c", "x", "y"]);
  });

  it("lists disabled ids that match no seed once", () => {
    const result = resolveVariantGroups(
      seeds,
      team([], ["zz", "b", "yy", "zz"]),
    );
    expect(result.unmatchedDisabled).toEqual(["zz", "yy"]);
  });

  it("freezes results and leaves inputs unchanged", () => {
    const seedCopy = [...seeds];
    const t = team([syn("x", ["x1", "x2"], "team")], ["a"]);
    const result = resolveVariantGroups(seeds, t);
    expect(Object.isFrozen(result.groups)).toBe(true);
    expect(Object.isFrozen(result.unmatchedDisabled)).toBe(true);
    expect(seeds).toEqual(seedCopy);
    expect(t.groups).toHaveLength(1);
    expect(t.disabled).toEqual(["a"]);
  });

  describe("overlap with a team group", () => {
    const loginSeed: VariantGroup = {
      id: "login",
      kind: "verb-noun",
      noun: "login",
      verb: "log in",
      source: "seed",
    };
    const logIn: VariantGroup = {
      id: "log-in",
      kind: "verb-noun",
      noun: "Log-In",
      verb: "log in",
      source: "team",
    };

    it("switches off a seed that shares one word, and adds the team group", () => {
      const mine = syn("m", ["b2", "zz"], "team");
      const result = resolveVariantGroups(seeds, team([mine]));
      expect(result.groups).toEqual([seeds[0], seeds[2], mine]);
    });

    it("finds the overlap through normalisation", () => {
      const result = resolveVariantGroups(
        [syn("a", ["a1", "a2"]), loginSeed],
        team([logIn]),
      );
      expect(result.groups).toEqual([syn("a", ["a1", "a2"]), logIn]);
    });

    it("works from a team verb-noun group to a seed synonym group", () => {
      const mine: VariantGroup = {
        id: "m",
        kind: "verb-noun",
        noun: "zz",
        verb: "B-1",
        source: "team",
      };
      const result = resolveVariantGroups(seeds, team([mine]));
      expect(result.groups).toEqual([seeds[0], seeds[2], mine]);
    });

    it("works from a team synonym group to a seed verb-noun group", () => {
      const mine = syn("m", ["LOG IN", "zz"], "team");
      const result = resolveVariantGroups([...seeds, loginSeed], team([mine]));
      expect(result.groups).toEqual([...seeds, mine]);
    });

    it("switches off two seeds that one team group overlaps", () => {
      const mine = syn("m", ["a1", "c2"], "team");
      const result = resolveVariantGroups(seeds, team([mine]));
      expect(result.groups).toEqual([seeds[1], mine]);
    });

    it("keeps the seed position for a same-id group and switches off another overlapped seed", () => {
      const mine = syn("b", ["b1", "c1"], "team");
      const result = resolveVariantGroups(seeds, team([mine]));
      expect(result.groups).toEqual([seeds[0], mine]);
    });

    it("keeps same-id replacement in place when nothing else overlaps", () => {
      const mine = syn("b", ["q1", "q2"], "team");
      const result = resolveVariantGroups(seeds, team([mine]));
      expect(result.groups).toEqual([seeds[0], mine, seeds[2]]);
    });

    it("does not switch off a team group, or fail, when the seed is disabled too", () => {
      const first = syn("m", ["b1", "zz"], "team");
      const second = syn("n", ["zz", "yy"], "team");
      const result = resolveVariantGroups(
        seeds,
        team([first, second], ["b", "gone"]),
      );
      expect(result.groups).toEqual([seeds[0], seeds[2], first, second]);
      expect(result.unmatchedDisabled).toEqual(["gone"]);
    });

    it("gives the same result as before when no word overlaps", () => {
      const mine = syn("m", ["m1", "m2"], "team");
      const result = resolveVariantGroups(seeds, team([mine]));
      expect(result.groups).toEqual([...seeds, mine]);
    });

    it(
      "stays fast for 1,000 team groups of 20 words",
      { timeout: 30_000 },
      () => {
        const many = (prefix: string, source: "seed" | "team") =>
          Array.from({ length: 1000 }, (_, i) =>
            syn(
              `${prefix}${String(i)}`,
              Array.from(
                { length: 20 },
                (_w, w) => `${prefix}w${String(i)}x${String(w)}`,
              ),
              source,
            ),
          );
        const manySeeds = many("s", "seed");
        const manyTeam = many("t", "team");
        // Good code takes about 10 ms here; a nested scan of all team words per
        // seed word takes about 650 ms. 300 ms leaves good code about 20 times
        // headroom for slower CI machines and still catches that scan.
        const start = performance.now();
        const result = resolveVariantGroups(manySeeds, team(manyTeam));
        expect(performance.now() - start).toBeLessThan(300);
        expect(result.groups).toHaveLength(2000);
      },
    );
  });
});

describe("chosen terms", () => {
  const dropdown = syn("dropdown", ["dropdown", "drop-down", "Drop  Down"]);
  const login: VariantGroup = {
    id: "login",
    kind: "verb-noun",
    noun: "login",
    verb: "log in",
    source: "seed",
  };
  const shipped = [dropdown, login, syn("c", ["c1", "c2"])];

  function choosing(
    entries: [string, string][],
    groups: VariantGroup[] = [],
    disabled: string[] = [],
  ): TeamVariants {
    return {
      ...team(groups, disabled),
      seedPreferences: entries.map(([id, preferred], index) => ({
        id,
        preferred,
        key: `groups[${String(index + 1)}].preferred`,
        line: index + 4,
      })),
    };
  }

  it("puts the shipped spelling on a new group, in place", () => {
    const result = resolveVariantGroups(
      shipped,
      choosing([["dropdown", " drop down "]]),
    );
    expect(result.groups).toEqual([
      { ...dropdown, preferred: "Drop  Down" },
      login,
      shipped[2],
    ]);
    expect(Object.isFrozen(result.groups[0])).toBe(true);
    expect(result.groups[0]?.source).toBe("seed");
    expect(dropdown).not.toHaveProperty("preferred");
    expect(result.preferenceErrors).toEqual([]);
    expect(result.unusedPreferences).toEqual([]);
  });

  it("refuses a word the group does not hold and lists its words", () => {
    const result = resolveVariantGroups(
      shipped,
      choosing([["dropdown", "menu"]]),
    );
    expect(result.preferenceErrors).toEqual([
      {
        key: "groups[1].preferred",
        line: 4,
        message:
          'groups[1].preferred must be one of this group\'s words: "dropdown", "drop-down", "Drop  Down".',
      },
    ]);
    expect(result.groups[0]).toBe(dropdown);
    expect(result.unusedPreferences).toEqual([]);
  });

  it("refuses a choice on a verb and noun group", () => {
    const result = resolveVariantGroups(
      shipped,
      choosing([["login", "login"]]),
    );
    expect(result.preferenceErrors).toEqual([
      {
        key: "groups[1].preferred",
        line: 4,
        message:
          'groups[1].preferred is only for the "synonym" kind, and Tulis\'s built-in group with this id is a verb and noun pair.',
      },
    ]);
    expect(result.groups[1]).toBe(login);
  });

  it("gives the errors in file order, not shipped list order", () => {
    const result = resolveVariantGroups(
      shipped,
      choosing([
        ["c", "nothing"],
        ["dropdown", "menu"],
      ]),
    );
    expect(result.preferenceErrors.map((issue) => issue.line)).toEqual([4, 5]);
  });

  it.each([
    [20, undefined],
    [23, "3 more problems not shown."],
  ])("keeps the first 20 of %i errors", (count, last) => {
    const many = Array.from({ length: count }, (_unused, index) =>
      syn(`g${String(index)}`, [`a${String(index)}`, `b${String(index)}`]),
    );
    const result = resolveVariantGroups(
      many,
      choosing(many.map((group) => [group.id, "nothing"])),
    );
    const lines = result.preferenceErrors.map((issue) => issue.line);
    expect(lines.slice(0, 20)).toEqual(
      Array.from({ length: 20 }, (_unused, index) => index + 4),
    );
    expect(result.preferenceErrors[20]?.message).toBe(last);
    expect(result.preferenceErrors).toHaveLength(last === undefined ? 20 : 21);
  });

  it("lists choices with no shipped group in use, in file order", () => {
    const mine = syn("mine", ["c1", "other"], "team");
    const result = resolveVariantGroups(
      shipped,
      choosing(
        [
          ["constructor", "a"],
          ["c", "c1"],
          ["login", "nothing"],
          ["mine", "other"],
        ],
        [mine],
        ["login"],
      ),
    );
    expect(result.unusedPreferences).toEqual([
      "constructor",
      "c",
      "login",
      "mine",
    ]);
    expect(result.preferenceErrors).toEqual([]);
  });

  it("does not apply a choice to a replaced group", () => {
    const mine = syn("dropdown", ["menu", "list"], "team");
    const result = resolveVariantGroups(
      shipped,
      choosing([["dropdown", "dropdown"]], [mine]),
    );
    expect(result.groups[0]).toBe(mine);
    expect(result.unusedPreferences).toEqual(["dropdown"]);
  });
});
