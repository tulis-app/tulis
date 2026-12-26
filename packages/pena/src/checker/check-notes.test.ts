import { describe, expect, it } from "vitest";
import {
  ignoreCommentMessage,
  moreIgnoreCommentsMessage,
  moreWarningsMessage,
  prodCopyUnavailableMessage,
  unmatchedDisabledMessage,
  unusedPreferenceMessage,
  wholePageFallbackMessage,
} from "./check-notes.js";

const ESCAPE = String.fromCodePoint(0x1b);

describe("check notes", () => {
  it("names the line of an ignore comment problem", () => {
    expect(
      ignoreCommentMessage({ code: "stray-end", line: 1_200, column: 1 }),
    ).toBe("Line 1,200: tulis-ignore-end has no start, no effect.");
  });

  it("counts the problems left out", () => {
    expect(moreIgnoreCommentsMessage(1)).toBe(
      "+ 1 more ignore comment problem",
    );
    expect(moreIgnoreCommentsMessage(2)).toBe(
      "+ 2 more ignore comment problems",
    );
  });

  it("counts the other warnings left out", () => {
    expect(moreWarningsMessage(1)).toBe("+ 1 more warning");
    expect(moreWarningsMessage(1_200)).toBe("+ 1,200 more warnings");
  });

  it("makes the page and branch safe", () => {
    expect(
      prodCopyUnavailableMessage("skipped", `m${ESCAPE}`, `a${ESCAPE}.md`),
    ).toBe(
      "Note: a?.md on m? still counts toward your house style, because that version was skipped when read.",
    );
  });

  it("makes the page and branch of a whole page check safe", () => {
    expect(
      wholePageFallbackMessage(
        "base-not-a-file",
        `m${ESCAPE}`,
        `a${ESCAPE}.md`,
        false,
      ),
    ).toBe("Whole page checked: a?.md wasn't a normal file on m?.");
  });

  it("makes the name of a word group safe", () => {
    const id = `x${ESCAPE}`;
    expect(unmatchedDisabledMessage(id)).toContain('turns off "x?"');
    expect(unusedPreferenceMessage(id)).toContain('a term for "x?"');
  });

  it("cuts a long page name at 300 characters", () => {
    const message = prodCopyUnavailableMessage(
      "skipped",
      "main",
      "x".repeat(400),
    );
    expect(message).toContain(`Note: ${"x".repeat(300)}... on main`);
  });
});
