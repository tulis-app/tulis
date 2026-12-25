// Moving the cursor from one flag to the next, or back.
import {
  commands,
  Range,
  Selection,
  TextEditorRevealType,
  window,
  type TextEditor,
} from "vscode";
import type { Highlights } from "./highlights.js";
import { comparePlaces } from "./hover.js";
import {
  NO_FLAGS_MESSAGE,
  NO_PAGE_MESSAGE,
  RUN_VALIDATE_MESSAGE,
} from "./validate-text.js";
import { tell } from "./validate.js";
import type { PageFlag } from "./worker/messages.js";

/** Puts the cursor on a flag and scrolls to it. */
export function moveToFlag(editor: TextEditor, flag: PageFlag): void {
  const { line, character } = flag.start;
  editor.selection = new Selection(line, character, line, character);
  editor.revealRange(
    new Range(line, character, flag.end.line, flag.end.character),
    TextEditorRevealType.InCenterIfOutsideViewport,
  );
}

/** Puts the cursor on a flag, scrolls to it and shows what it says. */
export async function showFlag(
  editor: TextEditor,
  flag: PageFlag,
): Promise<void> {
  moveToFlag(editor, flag);
  // Without the argument, the hover would take the cursor away from the page.
  await commands.executeCommand("editor.action.showHover", {
    focus: "noAutoFocus",
  });
}

/**
 * Goes to the first flag that starts after the cursor, or the last that starts
 * before it, wrapping round at the ends, and shows what it says.
 */
export async function goToFlag(
  highlights: Pick<Highlights, "flags">,
  direction: "next" | "previous",
): Promise<void> {
  const editor = window.activeTextEditor;
  const language = editor?.document.languageId;
  if (editor === undefined || (language !== "markdown" && language !== "mdx")) {
    tell(NO_PAGE_MESSAGE);
    return;
  }
  const flags = highlights.flags(editor.document);
  if (flags === undefined) {
    tell(RUN_VALIDATE_MESSAGE);
    return;
  }
  const cursor = editor.selection.active;
  const flag =
    direction === "next"
      ? (flags.find(({ start }) => comparePlaces(start, cursor) > 0) ??
        flags[0])
      : (flags.findLast(({ start }) => comparePlaces(start, cursor) < 0) ??
        flags.at(-1));
  if (flag === undefined) {
    tell(NO_FLAGS_MESSAGE);
    return;
  }
  await showFlag(editor, flag);
}
