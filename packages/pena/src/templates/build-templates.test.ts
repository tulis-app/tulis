import { describe, expect, it } from "vitest";
import type { VariantGroup } from "../config/variants-types.js";
import { prepareDoc, type PreparedDoc } from "../prepare/prepare-doc.js";
import {
  buildTemplates,
  createTemplateTerms,
  groupPlaceholder,
} from "./build-templates.js";
import { MAX_TEMPLATE_LENGTH } from "./template-types.js";

const signIn: VariantGroup = {
  id: "sign-in",
  kind: "synonym",
  variants: ["sign in", "log in"],
  source: "team",
};

const logIn: VariantGroup = {
  id: "log-in",
  kind: "verb-noun",
  noun: "login",
  verb: "log in",
  source: "team",
};

function prepared(text: string): PreparedDoc {
  const doc = prepareDoc(text, "markdown");
  if (doc.kind !== "prepared") {
    throw new Error("expected a prepared doc");
  }
  return doc;
}

function build(text: string, groups: readonly VariantGroup[] = []) {
  return buildTemplates(prepared(text), createTemplateTerms(groups));
}

describe("buildTemplates", () => {
  it("masks a group match and records the capitalised words", () => {
    // "To" is 0 to 2; "To begin, {SIGN_IN} to the " is 27 long, so "SAP" is 27 to 30.
    expect(build("To begin, log in to the SAP portal.\n", [signIn])).toEqual([
      ["To begin, {SIGN_IN} to the SAP portal.", 1, [0, 2, 27, 30], 0, 35],
    ]);
  });

  it("replaces the noun, the verb and an inflected form of a verb-noun group", () => {
    const templates = build(
      "Use the login page.\n\nPlease log in again.\n\nYou logged in earlier.\n",
      [logIn],
    );
    expect(templates.map((t) => t[0])).toEqual([
      "Use the {LOG_IN} page.",
      "Please {LOG_IN} again.",
      "You {LOG_IN} earlier.",
    ]);
  });

  it("keeps built-in placeholders", () => {
    const templates = build("Click **Save** and run `npm test` now.\n");
    expect(templates.map((t) => t[0])).toEqual([
      "Click {UI} and run {CODE} now.",
    ]);
  });

  it("turns soft wraps and extra spaces into single spaces", () => {
    const templates = build("First line   has\nsecond    line here.\n");
    expect(templates).toEqual([
      ["First line has second line here.", 1, [0, 5], 0, 37],
    ]);
    const later = build("Intro sentence here.\n\nSecond   line\nwraps over.\n");
    expect(later[1]).toEqual(["Second line wraps over.", 3, [0, 6], 22, 47]);
  });

  it("leaves out headings and table cells, keeps list and quote paragraphs", () => {
    const text = [
      "# Heading with many words",
      "",
      "| Column one here | Column two here |",
      "| --- | --- |",
      "| Cell with many words | Another cell with words |",
      "",
      "- A list item with words",
      "",
      "> A quote with words",
      "",
    ].join("\n");
    expect(build(text).map((t) => t[0])).toEqual([
      "A list item with words",
      "A quote with words",
    ]);
  });

  it("leaves out sentences with fewer than three words", () => {
    expect(build("For example:\n\nSee `code`.\n")).toEqual([]);
    expect(build("Use `x` now please.\n").length).toBe(1);
    expect(build("One two three.\n")).toEqual([
      ["One two three.", 1, [0, 3], 0, 14],
    ]);
  });

  it("applies the length limit in code units", () => {
    const text500 = "x y " + "a".repeat(MAX_TEMPLATE_LENGTH - 5) + ".";
    expect(text500.length).toBe(MAX_TEMPLATE_LENGTH);
    expect(build(text500 + "\n").length).toBe(1);
    expect(build("x y " + "a".repeat(MAX_TEMPLATE_LENGTH - 4) + ".\n")).toEqual(
      [],
    );
  });

  it("keeps the leftmost, longest match when groups overlap", () => {
    const short: VariantGroup = {
      id: "short",
      kind: "synonym",
      variants: ["log in", "enter"],
      source: "team",
    };
    const long: VariantGroup = {
      id: "long",
      kind: "synonym",
      variants: ["log in to", "get inside"],
      source: "team",
    };
    expect(build("Please log in to the portal.\n", [short, long])).toEqual([
      ["Please {LONG} the portal.", 1, [0, 6], 0, 28],
    ]);
    expect(build("Please log in to the portal.\n", [long, short])).toEqual([
      ["Please {LONG} the portal.", 1, [0, 6], 0, 28],
    ]);
  });

  it("leaves matched words out of names and keeps whole mixed-case tokens", () => {
    const group: VariantGroup = {
      id: "git-hub",
      kind: "synonym",
      variants: ["Open Repo", "view repo"],
      source: "team",
    };
    const templates = build("Open Repo in GitLab's iOS and SSH today.\n", [
      group,
    ]);
    // "{GIT_HUB} in GitLab's iOS and SSH today."
    expect(templates).toEqual([
      [
        "{GIT_HUB} in GitLab's iOS and SSH today.",
        1,
        [13, 21, 22, 25, 30, 33],
        0,
        40,
      ],
    ]);
  });

  it("drops sentences in an ignored block", () => {
    const text = [
      "Kept sentence one here.",
      "",
      "<!-- tulis-ignore-start -->",
      "",
      "Hidden sentence goes here.",
      "",
      "<!-- tulis-ignore-end -->",
      "",
      "Kept sentence two here.",
      "",
    ].join("\n");
    expect(build(text).map((t) => t[0])).toEqual([
      "Kept sentence one here.",
      "Kept sentence two here.",
    ]);
  });

  it("is plain data", () => {
    const result = build("To begin, log in to the SAP portal.\n", [signIn]);
    expect(JSON.parse(JSON.stringify(result))).toEqual(result);
  });

  it("gives no templates for a doc with no groups and no prose", () => {
    expect(build("")).toEqual([]);
  });
});

describe("groupPlaceholder", () => {
  it("upper-cases and joins with underscores", () => {
    expect(groupPlaceholder("sign-in")).toBe("{SIGN_IN}");
    expect(groupPlaceholder("a1-b2")).toBe("{A1_B2}");
  });

  it("throws for ids that are not valid", () => {
    expect(() => groupPlaceholder("Sign-In")).toThrow(Error);
    expect(() => groupPlaceholder("")).toThrow(Error);
    expect(() => groupPlaceholder("a--b")).toThrow(Error);
  });
});
