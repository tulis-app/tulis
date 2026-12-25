// Applying the fix of a flag, from the lightbulb or anywhere else.
import {
  CodeAction,
  CodeActionKind,
  commands,
  EndOfLine,
  Range,
  workspace,
  WorkspaceEdit,
  type CodeActionProvider,
  type TextDocument,
} from "vscode";
import type { Highlights } from "./highlights.js";
import { flagsTouching } from "./hover.js";
import type { FlagFix, PageEdit } from "./worker/messages.js";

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

/** The fix's edits, when the page still holds everything they were made for. */
function editsFor(
  document: TextDocument,
  fix: FlagFix,
): readonly PageEdit[] | undefined {
  return fix.kind === "edits" &&
    fix.edits.every((edit) => stillThere(document, edit))
    ? fix.edits
    : undefined;
}

/** All the edits as one change, so that one undo takes them back. */
function changeFor(
  document: TextDocument,
  edits: readonly PageEdit[],
): WorkspaceEdit {
  const lineEnding = document.eol === EndOfLine.CRLF ? "\r\n" : "\n";
  const change = new WorkspaceEdit();
  for (const edit of edits) {
    const text = edit.after.replace(LINE_BREAKS, lineEnding);
    change.replace(document.uri, rangeOf(edit), text);
  }
  return change;
}

export function canApply(document: TextDocument, fix: FlagFix): boolean {
  return editsFor(document, fix) !== undefined;
}

/** True when the fix is now in the page. */
export async function applyFix(
  document: TextDocument,
  fix: FlagFix,
): Promise<boolean> {
  const edits = editsFor(document, fix);
  if (edits === undefined) return false;
  try {
    if (!(await workspace.applyEdit(changeFor(document, edits)))) return false;
  } catch {
    return false;
  }
  // The fix is in the page whatever becomes of the new check, so it isn't
  // waited for.
  commands
    .executeCommand(RECHECK_AFTER_FIX_COMMAND, document.uri.toString())
    .then(undefined, () => undefined);
  return true;
}

function quickFix(
  document: TextDocument,
  title: string,
  edits: readonly PageEdit[],
): CodeAction {
  const action = new CodeAction(title, CodeActionKind.QuickFix);
  action.edit = changeFor(document, edits);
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
      return flagsTouching(flags, range.start, range.end).flatMap(({ fix }) => {
        const edits = editsFor(document, fix);
        return fix.kind === "edits" && edits !== undefined
          ? [quickFix(document, fix.title, edits)]
          : [];
      });
    },
  };
}
