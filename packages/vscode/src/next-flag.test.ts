import { beforeEach, describe, expect, it } from "vitest";
import { goToFlag, showFlag } from "./next-flag.js";
import { makeFlag } from "./test-support/flags.js";
import {
  executed,
  focusEditor,
  informationMessages,
  openPage,
  Range,
  reset,
  Selection,
  showPages,
  TextEditorRevealType,
  type FakeEditor,
} from "./test-support/vscode.js";
import type { PageFlag } from "./worker/messages.js";

const TEXT = "one two three\nfour five six\n";

function flag(
  line: number,
  from: number,
  to: number,
  level: PageFlag["level"] = "strong",
): PageFlag {
  return makeFlag({
    level,
    start: { line, character: from },
    end: { line, character: to },
  });
}

const TWO = flag(0, 4, 7);
const FOUR = flag(1, 0, 4, "hint");
const SIX = flag(1, 10, 13);
const ALL = [TWO, FOUR, SIX];

function open(name = "page.md"): FakeEditor {
  const [editor] = showPages(openPage(TEXT, name));
  if (editor === undefined) throw new Error("No editor.");
  return editor;
}

/** Where the cursor lands after going from a place. */
async function from(
  line: number,
  character: number,
  direction: "next" | "previous",
  flags: readonly PageFlag[] = ALL,
) {
  const editor = open();
  editor.selection = new Selection(line, character, line, character);
  await goToFlag({ flags: () => flags }, direction);
  const { active, anchor } = editor.selection;
  expect(anchor).toEqual(active);
  return [active.line, active.character];
}

const messages = () => informationMessages.map(({ message }) => message);

beforeEach(reset);

describe("going to a flag", () => {
  it("goes to the next one that starts after the cursor", async () => {
    expect(await from(0, 0, "next")).toEqual([0, 4]);
    expect(await from(0, 4, "next")).toEqual([1, 0]);
    expect(await from(1, 0, "next")).toEqual([1, 10]);
  });

  it("goes to the previous one that starts before the cursor", async () => {
    expect(await from(1, 13, "previous")).toEqual([1, 10]);
    expect(await from(1, 10, "previous")).toEqual([1, 0]);
    expect(await from(1, 0, "previous")).toEqual([0, 4]);
  });

  it("wraps round at both ends", async () => {
    expect(await from(1, 10, "next")).toEqual([0, 4]);
    expect(await from(1, 13, "next")).toEqual([0, 4]);
    expect(await from(0, 4, "previous")).toEqual([1, 10]);
    expect(await from(0, 0, "previous")).toEqual([1, 10]);
  });

  it("goes back to the start of the flag the cursor is inside", async () => {
    expect(await from(0, 6, "previous")).toEqual([0, 4]);
    expect(await from(0, 6, "next")).toEqual([1, 0]);
  });

  it("counts from the cursor's end of a selection", async () => {
    const editor = open();
    editor.selection = new Selection(0, 0, 0, 5);
    await goToFlag({ flags: () => ALL }, "next");
    expect(editor.selection).toEqual(new Selection(1, 0, 1, 0));
    editor.selection = new Selection(1, 13, 0, 9);
    await goToFlag({ flags: () => ALL }, "previous");
    expect(editor.selection).toEqual(new Selection(0, 4, 0, 4));
  });

  it("stays on the only flag", async () => {
    for (const direction of ["next", "previous"] as const) {
      expect(await from(0, 4, direction, [TWO])).toEqual([0, 4]);
    }
  });

  it("passes flags that start at the same place in one step", async () => {
    const flags = [TWO, flag(0, 4, 13, "hint"), FOUR];
    expect(await from(0, 0, "next", flags)).toEqual([0, 4]);
    expect(await from(0, 4, "next", flags)).toEqual([1, 0]);
    expect(await from(1, 0, "previous", flags)).toEqual([0, 4]);
    expect(await from(0, 4, "previous", flags)).toEqual([1, 0]);
  });

  it("scrolls to the flag and shows what it says, cursor in the page", async () => {
    const editor = open();
    await goToFlag({ flags: () => ALL }, "next");
    expect(editor.reveals).toEqual([
      {
        range: new Range(0, 4, 0, 7),
        type: TextEditorRevealType.InCenterIfOutsideViewport,
      },
    ]);
    expect(executed).toEqual([
      { id: "editor.action.showHover", args: [{ focus: "noAutoFocus" }] },
    ]);
    expect(messages()).toEqual([]);
  });

  it("works on MDX pages", async () => {
    const editor = open("page.mdx");
    await goToFlag({ flags: () => ALL }, "next");
    expect(editor.selection.active).toMatchObject({ line: 0, character: 4 });
  });
});

describe("showing a flag", () => {
  interface Shows {
    show(
      editor: Pick<FakeEditor, "selection" | "revealRange">,
      flag: PageFlag,
    ): Promise<void>;
  }
  const shows: Shows = { show: showFlag };

  it("moves the cursor to its start, scrolls and shows what it says", async () => {
    const editor = open();
    await shows.show(editor, SIX);
    expect(editor.selection).toEqual(new Selection(1, 10, 1, 10));
    expect(editor.reveals).toEqual([
      {
        range: new Range(1, 10, 1, 13),
        type: TextEditorRevealType.InCenterIfOutsideViewport,
      },
    ]);
    expect(executed).toEqual([
      { id: "editor.action.showHover", args: [{ focus: "noAutoFocus" }] },
    ]);
  });
});

describe("when there is nowhere to go", () => {
  it.each([
    ["Run Validate first.", undefined],
    ["No flags on this page.", []],
  ])("says %s", async (message, flags) => {
    const editor = open();
    await goToFlag({ flags: () => flags }, "next");
    expect(messages()).toEqual([message]);
    expect(editor.reveals).toEqual([]);
    expect(executed).toEqual([]);
  });

  it("asks for a Markdown or MDX page", async () => {
    const asked = "Open a Markdown or MDX page first, then run Validate.";
    open("notes.txt");
    await goToFlag({ flags: () => ALL }, "next");
    focusEditor(undefined);
    await goToFlag({ flags: () => ALL }, "previous");
    expect(messages()).toEqual([asked, asked]);
    expect(executed).toEqual([]);
  });
});
