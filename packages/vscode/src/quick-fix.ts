// The fixes the lightbulb offers for flags.
import {
  CodeAction,
  CodeActionKind,
  EndOfLine,
  Range,
  WorkspaceEdit,
  type CodeActionProvider,
  type TextDocument,
} from "vscode";
import type { Highlights } from "./highlights.js";
import { flagsTouching } from "./hover.js";
import type { PageEdit } from "./worker/messages.js";

/** Run by VS Code once a fix is in the page, with the page's address. */
export const RECHECK_AFTER_FIX_COMMAND = "tulis.recheckAfterFix";

export const providedCodeActionKinds = [CodeActionKind.QuickFix];

const LINE_BREAKS = /\r\n|\r|\n/g;

function rangeOf({ start, end }: PageEdit): Range {
  return new Range(start.line, start.character, end.line, end.character);
}

/** True while the page still holds what was checked where the edit goes. */
function stillThere(document: TextDocument, edit: PageEdit): boolean {
  const now = document.getText(rangeOf(edit));
  return (
    now.replace(LINE_BREAKS, "\n") === edit.before.replace(LINE_BREAKS, "\n")
  );
}

function quickFix(
  document: TextDocument,
  title: string,
  edits: readonly PageEdit[],
): CodeAction {
  const lineEnding = document.eol === EndOfLine.CRLF ? "\r\n" : "\n";
  const change = new WorkspaceEdit();
  for (const edit of edits) {
    const text = edit.after.replace(LINE_BREAKS, lineEnding);
    change.replace(document.uri, rangeOf(edit), text);
  }
  const action = new CodeAction(title, CodeActionKind.QuickFix);
  action.edit = change;
  action.command = {
    command: RECHECK_AFTER_FIX_COMMAND,
    title,
    arguments: [document.uri.toString()],
  };
  return action;
}

export function createQuickFixes(
  highlights: Pick<Highlights, "flags">,
): CodeActionProvider {
  return {
    provideCodeActions(document, range, context) {
      if (context.only?.contains(CodeActionKind.QuickFix) === false) return [];
      const flags = highlights.flags(document) ?? [];
      return flagsTouching(flags, range.start, range.end).flatMap(({ fix }) =>
        fix.kind === "edits" &&
        fix.edits.every((edit) => stillThere(document, edit))
          ? [quickFix(document, fix.title, fix.edits)]
          : [],
      );
    },
  };
}
