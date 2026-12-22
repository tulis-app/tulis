import { describe, expect, it } from "vitest";
import { checkVariants } from "../config/check-variants.js";
import type {
  RejectedGroup,
  TeamVariants,
  VariantGroup,
} from "../config/variants-types.js";
import { EMPTY_TEAM_VARIANTS } from "../config/variants-types.js";
import {
  currentPendingGroups,
  isSettledPair,
  seedGroupsSwitchedOff,
  toConfirmedGroup,
} from "./pending-review.js";
import type { PendingGroup, PendingGroups } from "./pending-types.js";

function synonym(id: string, ...variants: string[]): VariantGroup {
  return { id, kind: "synonym", variants, source: "team" };
}

function verbNoun(id: string, noun: string, verb: string): VariantGroup {
  return { id, kind: "verb-noun", noun, verb, source: "seed" };
}

function pending(id: string, a: string, b: string): PendingGroup {
  return {
    id,
    words: [a, b],
    templates: { templatePairs: 2, docs: 2, examples: [] },
    history: undefined,
  };
}

const ADDON = verbNoun("addon", "add-on", "add on");
const CLICK = synonym("click-select", "click", "select");
const TAP = synonym("tap-group", "tap", "touch");

describe("isSettledPair", () => {
  it("is false when nothing covers the pair", () => {
    expect(isSettledPair(["click", "select"], [], [])).toBe(false);
  });

  it("is true for words with the same spelling key", () => {
    expect(isSettledPair(["add-on", "addon"], [], [])).toBe(true);
    expect(isSettledPair(["Log-In", "login"], [], [])).toBe(true);
    expect(isSettledPair(["log in", "login"], [], [])).toBe(true);
  });

  it("is true when both words are in one group, by swap spelling", () => {
    expect(isSettledPair(["click", "select"], [CLICK], [])).toBe(true);
  });

  it("is true when a word is only an inflected form of a group word", () => {
    expect(isSettledPair(["clicks", "selected"], [CLICK], [])).toBe(true);
  });

  it("is true for add-on and addon against a verb-noun group", () => {
    expect(isSettledPair(["add-on", "addon"], [ADDON], [])).toBe(true);
    expect(isSettledPair(["addon", "add on"], [ADDON], [])).toBe(true);
  });

  it("is true when both words are in one group by spelling key only", () => {
    const group = synonym("log", "Log-In", "sign in");
    expect(isSettledPair(["login", "signin"], [group], [])).toBe(true);
  });

  it("is true for a rejected pair, in any case and order", () => {
    const rejected: RejectedGroup[] = [{ variants: ["SELECT", "Click"] }];
    expect(isSettledPair(["click", "select"], [], rejected)).toBe(true);
  });

  it("stays false for words in two different groups", () => {
    expect(isSettledPair(["click", "tap"], [CLICK, TAP], [])).toBe(false);
  });

  it("stays false when only one word is in a group", () => {
    expect(isSettledPair(["click", "press"], [CLICK], [])).toBe(false);
    expect(isSettledPair(["press", "select"], [CLICK], [])).toBe(false);
  });

  it("stays false when a rejected entry holds only one of the words", () => {
    const rejected: RejectedGroup[] = [{ variants: ["click", "choose"] }];
    expect(isSettledPair(["click", "select"], [], rejected)).toBe(false);
  });
});

describe("currentPendingGroups", () => {
  const saved: PendingGroups = {
    groups: [
      pending("a-b", "alpha", "bravo"),
      pending("click-select", "click", "select"),
      pending("add-on-addon", "add-on", "addon"),
      pending("tap-touch", "tap", "touch"),
      pending("e-f", "echo", "foxtrot"),
    ],
    overLimit: 7,
  };

  it("drops settled pairs and keeps the order", () => {
    const result = currentPendingGroups(
      saved,
      [CLICK],
      [{ variants: ["tap", "touch"] }],
    );
    expect(result.groups.map((g) => g.id)).toEqual(["a-b", "e-f"]);
  });

  it("drops a group whose ID a group in use has taken", () => {
    const taken = synonym("tap-touch", "pat", "press");
    const result = currentPendingGroups(saved, [taken], []);
    expect(result.groups.map((g) => g.id)).not.toContain("tap-touch");
    expect(result.groups).toHaveLength(3);
  });

  it("drops a pair variants.yaml can't hold, and keeps a 100-character word", () => {
    const bidi = String.fromCodePoint(0x202e);
    const list: PendingGroups = {
      groups: [
        pending("long-ok", "a".repeat(100), "bravo"),
        pending("too-long", "a".repeat(101), "bravo"),
        pending("has-bidi", `ab${bidi}cd`, "bravo"),
        pending("has-newline", "ab\ncd", "bravo"),
      ],
      overLimit: 2,
    };
    const result = currentPendingGroups(list, [], []);
    expect(result.groups.map((g) => g.id)).toEqual(["long-ok"]);
    expect(result.overLimit).toBe(2);
  });

  it("leaves overLimit as saved", () => {
    expect(currentPendingGroups(saved, [CLICK], []).overLimit).toBe(7);
  });

  it("gives an empty list for an empty input", () => {
    expect(
      currentPendingGroups({ groups: [], overLimit: 0 }, [CLICK], []),
    ).toEqual({ groups: [], overLimit: 0 });
  });
});

describe("toConfirmedGroup", () => {
  it("gives a synonym group from the two words", () => {
    expect(toConfirmedGroup(pending("a-b", "alpha", "bravo"))).toEqual({
      id: "a-b",
      kind: "synonym",
      variants: ["alpha", "bravo"],
    });
  });

  it("passes the existing check as a group written to variants.yaml", () => {
    const group = toConfirmedGroup(pending("click-select", "click", "select"));
    const result = checkVariants({
      version: 1,
      groups: [{ ...group, source: "discovered" }],
    });
    expect(result.errors).toEqual([]);
    expect(result.variants.groups).toEqual([
      {
        id: "click-select",
        kind: "synonym",
        variants: ["click", "select"],
        source: "discovered",
      },
    ]);
  });
});

describe("seedGroupsSwitchedOff", () => {
  const LOGIN = verbNoun("login", "login", "log in");
  const SIGNUP = verbNoun("signup", "signup", "sign up");
  const SEEDS = [LOGIN, SIGNUP, synonym("open", "open", "launch")];

  function added(
    id: string,
    ...variants: string[]
  ): {
    id: string;
    kind: "synonym";
    variants: string[];
  } {
    return { id, kind: "synonym", variants };
  }

  it("gives none when no word is shared", () => {
    expect(
      seedGroupsSwitchedOff(
        SEEDS,
        EMPTY_TEAM_VARIANTS,
        added("x", "tap", "touch"),
      ),
    ).toEqual([]);
  });

  it("gives the seed that shares a word", () => {
    expect(
      seedGroupsSwitchedOff(
        SEEDS,
        EMPTY_TEAM_VARIANTS,
        added("x", "login", "enter"),
      ),
    ).toEqual([LOGIN]);
  });

  it("matches by spelling key", () => {
    expect(
      seedGroupsSwitchedOff(
        SEEDS,
        EMPTY_TEAM_VARIANTS,
        added("x", "Log In", "enter"),
      ),
    ).toEqual([LOGIN]);
  });

  it("does not list a seed an earlier team group already switched off", () => {
    const team: TeamVariants = {
      ...EMPTY_TEAM_VARIANTS,
      groups: [synonym("mine", "login", "access")],
    };
    expect(
      seedGroupsSwitchedOff(SEEDS, team, added("x", "log in", "enter")),
    ).toEqual([]);
  });

  it("gives two seeds in seed order", () => {
    expect(
      seedGroupsSwitchedOff(
        SEEDS,
        EMPTY_TEAM_VARIANTS,
        added("x", "signup", "login"),
      ),
    ).toEqual([LOGIN, SIGNUP]);
  });

  it("lists a seed with a chosen term that the new group switches off", () => {
    const open = SEEDS[2];
    const team: TeamVariants = {
      ...EMPTY_TEAM_VARIANTS,
      seedPreferences: [
        {
          id: "open",
          preferred: "open",
          key: "groups[1].preferred",
          line: 4,
        },
      ],
    };
    expect(
      seedGroupsSwitchedOff(SEEDS, team, added("x", "launch", "start")),
    ).toEqual([open]);
  });

  it("does not list a disabled seed", () => {
    const team: TeamVariants = { ...EMPTY_TEAM_VARIANTS, disabled: ["login"] };
    expect(
      seedGroupsSwitchedOff(SEEDS, team, added("x", "login", "enter")),
    ).toEqual([]);
  });
});
