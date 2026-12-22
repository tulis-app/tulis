import { describe, expect, it } from "vitest";
import {
  dismissNoWriterNameMessage,
  dismissRefusedMessage,
  dismissSavedMessages,
  dismissTeamChoiceMessage,
  dismissUnknownNameMessage,
} from "./dismiss-messages.js";

const ESC = String.fromCodePoint(0x1b);
const BIDI = String.fromCodePoint(0x202e);

describe("dismissSavedMessages", () => {
  it("says the flags show as less sure below the hide count", () => {
    expect(dismissSavedMessages("term.sign-in", 2, "ada.yaml")).toEqual([
      'Tulis saved your dismissal of "Wording: Sign in" (term.sign-in).',
      "Your team has dismissed it 2 times, so its flags show as less sure. At 5, Tulis stops showing them.",
      "Saved in .tulis/decisions/ada.yaml. Commit that file to share it with your team.",
    ]);
  });

  it("says 1 time for a total of 1", () => {
    expect(dismissSavedMessages("term.sign-in", 1, "ada.yaml")[1]).toBe(
      "Your team has dismissed it 1 time, so its flags show as less sure. At 5, Tulis stops showing them.",
    );
  });

  it("says Tulis no longer shows the flags at 5 and above", () => {
    expect(dismissSavedMessages("term.sign-in", 4, "a.yaml")[1]).toContain(
      "less sure",
    );
    expect(dismissSavedMessages("term.sign-in", 5, "a.yaml")[1]).toBe(
      "Your team has dismissed it 5 times, so Tulis no longer shows these flags.",
    );
    expect(dismissSavedMessages("term.sign-in", 1200, "a.yaml")[1]).toBe(
      "Your team has dismissed it 1,200 times, so Tulis no longer shows these flags.",
    );
  });

  it("uses the plain name of the check", () => {
    expect(dismissSavedMessages("heading.end-punct", 1, "a.yaml")[0]).toMatch(
      /^Tulis saved your dismissal of "[^"]+" \(heading\.end-punct\)\.$/,
    );
    expect(dismissSavedMessages("template.rewrite", 1, "a.yaml")[0]).toBe(
      'Tulis saved your dismissal of "Common sentence pattern" (template.rewrite).',
    );
  });

  it("makes every name safe for a terminal", () => {
    const hostile = `term.${ESC}[31m${BIDI}x\ny`;
    const text = dismissSavedMessages(hostile, 1, `a${ESC}.yaml`).join("\n");
    expect(text).not.toContain(ESC);
    expect(text).not.toContain(BIDI);
    expect(text.split("\n")).toHaveLength(3);
  });
});

describe("the other dismiss messages", () => {
  it("words the missing git user name", () => {
    expect(dismissNoWriterNameMessage()).toBe(
      `Tulis couldn't save this dismissal because your git user name isn't set. Set it with git config --global user.name "Your Name" and dismiss again.`,
    );
  });

  it("words an unknown name and makes it safe", () => {
    expect(dismissUnknownNameMessage("term.sign-on")).toBe(
      `Tulis doesn't know a check named "term.sign-on". Copy the name from the "Check name:" line of a flag in tulis check.`,
    );
    const hostile = dismissUnknownNameMessage(`${ESC}[31m${BIDI}x\ny`);
    expect(hostile).not.toContain(ESC);
    expect(hostile).not.toContain(BIDI);
    expect(hostile).not.toContain("\n");
  });

  it("words a file with problems and makes the name safe", () => {
    expect(dismissRefusedMessage("ada.yaml")).toBe(
      "Tulis can't save to .tulis/decisions/ada.yaml because the file has problems (listed above). Fix them and dismiss again.",
    );
    expect(dismissRefusedMessage(`a${ESC}b.yaml`)).not.toContain(ESC);
  });
});

describe("dismissTeamChoiceMessage", () => {
  it("names the term and the ignore comment", () => {
    expect(dismissTeamChoiceMessage("term.project", "project")).toBe(
      'Your team chose "project" for this check, so dismissing it won\'t hide its flags. To change that, edit the "preferred" line in .tulis/variants.yaml. To skip one place on a page, put <!-- tulis-ignore term.project --> above it.',
    );
  });

  it("makes the term and the name safe", () => {
    const hostile = `a${ESC}[31m\nb${BIDI}c`;
    const message = dismissTeamChoiceMessage(hostile, hostile);
    expect(message).toContain('chose "a?[31m?b?c"');
    expect(message).toContain("tulis-ignore a?[31m?b?c -->");
    for (const unsafe of [ESC, BIDI, "\n"]) {
      expect(message).not.toContain(unsafe);
    }
  });
});
