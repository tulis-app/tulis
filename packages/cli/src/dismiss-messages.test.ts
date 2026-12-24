import { describe, expect, it } from "vitest";
import {
  dismissNoWriterNameMessage,
  dismissNotSavedMessage,
  dismissRefusedMessage,
  dismissSavedMessages,
  dismissTeamChoiceMessage,
  dismissUnknownNameMessage,
} from "./dismiss-messages.js";

const ESC = String.fromCodePoint(0x1b);
const BIDI = String.fromCodePoint(0x202e);

describe("dismissSavedMessages", () => {
  it("shows the total, the hide limit and the file", () => {
    expect(dismissSavedMessages("term.sign-in", 2, "ada.yaml")).toEqual([
      "Dismissed Wording: Sign in (term.sign-in)",
      "",
      "  Team total  2. At 5, these flags are hidden.",
      "  Saved in    .tulis/decisions/ada.yaml. Commit it to share.",
    ]);
  });

  it("says the flags are now hidden from the limit on", () => {
    const total = (count: number) =>
      dismissSavedMessages("term.sign-in", count, "a.yaml")[2];
    expect(total(1)).toBe("  Team total  1. At 5, these flags are hidden.");
    expect(total(4)).toBe("  Team total  4. At 5, these flags are hidden.");
    expect(total(5)).toBe("  Team total  5. These flags are now hidden.");
    expect(total(1200)).toBe(
      "  Team total  1,200. These flags are now hidden.",
    );
  });

  it("uses the plain name of the check", () => {
    expect(dismissSavedMessages("template.rewrite", 1, "a.yaml")[0]).toBe(
      "Dismissed Common sentence pattern (template.rewrite)",
    );
  });

  it("makes every name safe for a terminal", () => {
    const hostile = `term.${ESC}[31m${BIDI}x\ny`;
    const text = dismissSavedMessages(hostile, 1, `a${ESC}.yaml`).join("\n");
    expect(text).not.toContain(ESC);
    expect(text).not.toContain(BIDI);
    expect(text.split("\n")).toHaveLength(4);
  });
});

describe("the other dismiss messages", () => {
  it("words the missing git user name", () => {
    expect(dismissNoWriterNameMessage()).toBe(
      `Not saved: your git user name isn't set. Run git config --global user.name "Your Name".`,
    );
  });

  it("words an unknown name and makes it safe", () => {
    expect(dismissUnknownNameMessage("term.sign-on")).toBe(
      `No check named "term.sign-on". Copy the name from a flag in tulis check.`,
    );
    const hostile = dismissUnknownNameMessage(`${ESC}[31m${BIDI}x\ny`);
    expect(hostile).not.toContain(ESC);
    expect(hostile).not.toContain(BIDI);
    expect(hostile).not.toContain("\n");
  });

  it("words a file with problems and makes the name safe", () => {
    expect(dismissRefusedMessage("ada.yaml")).toBe(
      "Not saved: fix the problems above in .tulis/decisions/ada.yaml first.",
    );
    expect(dismissRefusedMessage(`a${ESC}b.yaml`)).not.toContain(ESC);
  });

  it("words a refused save with its reason and makes both safe", () => {
    expect(
      dismissNotSavedMessage(
        "ada.yaml",
        "The change could not be written safely.",
      ),
    ).toBe(
      "Not saved in .tulis/decisions/ada.yaml: The change could not be written safely.",
    );
    const message = dismissNotSavedMessage(
      `a${ESC}b.yaml`,
      `bad${BIDI}\nreason`,
    );
    for (const unsafe of [ESC, BIDI, "\n"]) {
      expect(message).not.toContain(unsafe);
    }
  });
});

describe("dismissTeamChoiceMessage", () => {
  it("names the term and the ignore comment", () => {
    expect(dismissTeamChoiceMessage("term.project", "project")).toBe(
      'Not dismissed: your team chose "project" ("preferred" in .tulis/variants.yaml). To skip one place, put <!-- tulis-ignore term.project --> above it, or {/* tulis-ignore term.project */} in an .mdx page.',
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
