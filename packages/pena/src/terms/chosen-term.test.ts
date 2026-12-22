import { describe, expect, it } from "vitest";
import type { VariantGroup } from "../config/variants-types.js";
import {
  chosenDimensions,
  chosenTermFor,
  groupForDimension,
} from "./chosen-term.js";

function synonym(
  id: string,
  variants: string[],
  preferred?: string,
): VariantGroup {
  return {
    id,
    kind: "synonym",
    variants,
    source: "team",
    ...(preferred === undefined ? {} : { preferred }),
  };
}

const PLAIN = synonym("project", ["workspace", "project"], "project");
const POSITION = ["real-time", "real time", "live"];
const LOGIN: VariantGroup = {
  id: "login",
  kind: "verb-noun",
  noun: "login",
  verb: "log in",
  source: "seed",
};

describe("chosenTermFor", () => {
  it("applies to the one check of an ordinary group", () => {
    expect(chosenTermFor("term.project", [PLAIN])).toBe("project");
    expect(chosenTermFor("term.project.before-noun", [PLAIN])).toBeUndefined();
    expect(chosenTermFor("term.project.elsewhere", [PLAIN])).toBeUndefined();
  });

  it("applies to an ordinary group when the choice has a hyphen", () => {
    const group = synonym("email", ["e-mail", "email"], "e-mail");
    expect(chosenTermFor("term.email", [group])).toBe("e-mail");
  });

  it.each(["real time", "live"])(
    "applies to both positions for %j, which has no hyphen",
    (preferred) => {
      const group = synonym("real-time", POSITION, preferred);
      for (const place of ["before-noun", "elsewhere"]) {
        expect(chosenTermFor(`term.real-time.${place}`, [group])).toBe(
          preferred,
        );
      }
      expect(chosenTermFor("term.real-time", [group])).toBeUndefined();
    },
  );

  it("applies a hyphenated choice only before a noun", () => {
    const group = synonym("real-time", POSITION, "real-time");
    expect(chosenTermFor("term.real-time.before-noun", [group])).toBe(
      "real-time",
    );
    expect(chosenTermFor("term.real-time.elsewhere", [group])).toBeUndefined();
    expect(chosenTermFor("term.real-time", [group])).toBeUndefined();
  });

  it("keeps ids that start the same apart", () => {
    const groups = [
      synonym("log", ["log", "record"], "record"),
      synonym("log-in", ["log in", "sign in"], "sign in"),
    ];
    expect(chosenTermFor("term.log", groups)).toBe("record");
    expect(chosenTermFor("term.log-in", groups)).toBe("sign in");
    expect(chosenTermFor("term.log-in", groups.slice(0, 1))).toBeUndefined();
  });

  it.each([
    "term.other",
    "term.project.verb",
    "term.project-x",
    "term.",
    "heading.case.h1",
    "project",
  ])("gives nothing for %j", (dimension) => {
    expect(chosenTermFor(dimension, [PLAIN])).toBeUndefined();
  });

  it("gives nothing without a choice, or for a verb and noun group", () => {
    const groups = [synonym("project", ["workspace", "project"]), LOGIN];
    expect(chosenTermFor("term.project", groups)).toBeUndefined();
    expect(chosenTermFor("term.login.verb", groups)).toBeUndefined();
    expect(chosenTermFor("term.login.noun", groups)).toBeUndefined();
  });

  it("treats ids like __proto__ and constructor as plain text", () => {
    const groups = [
      synonym("__proto__", ["a", "b"], "a"),
      synonym("constructor", ["c", "d"], "d"),
    ];
    expect(chosenTermFor("term.__proto__", groups)).toBe("a");
    expect(chosenTermFor("term.constructor", groups)).toBe("d");
    expect(chosenTermFor("term.toString", groups)).toBeUndefined();
  });
});

describe("chosenDimensions", () => {
  it("gives the checks the choice covers", () => {
    expect(chosenDimensions(PLAIN)).toEqual(["term.project"]);
    expect(chosenDimensions(synonym("real-time", POSITION, "live"))).toEqual([
      "term.real-time.before-noun",
      "term.real-time.elsewhere",
    ]);
    expect(
      chosenDimensions(synonym("real-time", POSITION, "real-time")),
    ).toEqual(["term.real-time.before-noun"]);
  });

  it("is empty without a choice, or for a verb and noun group", () => {
    expect(chosenDimensions(synonym("a", ["b", "c"]))).toEqual([]);
    expect(chosenDimensions(LOGIN)).toEqual([]);
  });
});

describe("groupForDimension", () => {
  it("finds the group by the names the word checks use", () => {
    const groups = [PLAIN, LOGIN];
    expect(groupForDimension("term.project.elsewhere", groups)).toBe(PLAIN);
    expect(groupForDimension("term.login.verb", groups)).toBe(LOGIN);
    expect(groupForDimension("term.login", groups)).toBeUndefined();
    expect(groupForDimension("term.project.noun", groups)).toBeUndefined();
  });
});
