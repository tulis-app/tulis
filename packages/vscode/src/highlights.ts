// Draws a page's flags in every editor that shows it, and keeps them on their
// words while the writer types.
import {
  DecorationRangeBehavior,
  OverviewRulerLane,
  Range,
  ThemeColor,
  window,
  workspace,
  type TextDocument,
  type TextEditor,
} from "vscode";
import { moveFlags, textChanges } from "./move-flags.js";
import type { PageFlag } from "./worker/messages.js";

export interface Highlights {
  /** Shows these flags for a page, replacing any earlier ones. An empty list is a result too. */
  set(page: TextDocument, flags: readonly PageFlag[]): void;
  clear(page: TextDocument): void;
  /** Undefined when the page has no result. */
  flags(page: TextDocument): readonly PageFlag[] | undefined;
  /** Called after typing moved or dropped highlights of a page. */
  readonly onDidChange: (listener: (page: TextDocument) => void) => {
    dispose(): void;
  };
  /** Called with each change to a page's flags; undefined when it has none. */
  readonly onDidShow: (
    listener: (
      page: TextDocument,
      flags: readonly PageFlag[] | undefined,
    ) => void,
  ) => { dispose(): void };
  dispose(): void;
}

interface Result {
  readonly flags: readonly PageFlag[];
  /** The page's line endings when the flags were last right. */
  readonly eol: TextDocument["eol"];
}

function rangesOf(
  flags: readonly PageFlag[],
  level: PageFlag["level"],
): Range[] {
  return flags
    .filter((flag) => flag.level === level)
    .map(
      ({ start, end }) =>
        new Range(start.line, start.character, end.line, end.character),
    );
}

export function createHighlights(): Highlights {
  // The levels differ by shape, a tint or a dotted line, and not only colour.
  const strong = window.createTextEditorDecorationType({
    backgroundColor: new ThemeColor("tulis.driftBackground"),
    // Shows only in high contrast themes. VS Code draws it inside the box, so no text moves.
    borderStyle: "solid",
    borderWidth: "1px",
    borderColor: new ThemeColor("tulis.driftBorder"),
    // The tint is see-through and would not show in the ruler.
    overviewRulerColor: new ThemeColor("tulis.hintBorder"),
    overviewRulerLane: OverviewRulerLane.Full,
    rangeBehavior: DecorationRangeBehavior.ClosedClosed,
  });
  const hint = window.createTextEditorDecorationType({
    borderStyle: "none none dotted none",
    borderWidth: "0 0 2px 0",
    borderColor: new ThemeColor("tulis.hintBorder"),
    overviewRulerColor: new ThemeColor("tulis.hintBorder"),
    overviewRulerLane: OverviewRulerLane.Right,
    rangeBehavior: DecorationRangeBehavior.ClosedClosed,
  });
  // By page address, so a result outlives the editors that show it.
  const results = new Map<string, Result>();
  const listeners = new Set<(page: TextDocument) => void>();
  const showing = new Set<
    (page: TextDocument, flags: readonly PageFlag[] | undefined) => void
  >();

  function show(
    page: TextDocument,
    flags: readonly PageFlag[] | undefined,
  ): void {
    for (const listener of [...showing]) listener(page, flags);
  }

  function draw(editor: TextEditor): void {
    const flags = results.get(editor.document.uri.toString())?.flags ?? [];
    editor.setDecorations(strong, rangesOf(flags, "strong"));
    editor.setDecorations(hint, rangesOf(flags, "hint"));
  }

  function drawPage(page: TextDocument): void {
    const address = page.uri.toString();
    for (const editor of window.visibleTextEditors) {
      if (editor.document.uri.toString() === address) draw(editor);
    }
  }

  function clear(page: TextDocument): void {
    if (!results.delete(page.uri.toString())) return;
    drawPage(page);
    show(page, undefined);
  }

  const subscriptions = [
    strong,
    hint,
    window.onDidChangeVisibleTextEditors((editors) => {
      for (const editor of editors) draw(editor);
    }),
    workspace.onDidChangeTextDocument(({ document, contentChanges }) => {
      const before = results.get(document.uri.toString());
      if (before === undefined) return;
      const { eol } = document;
      const changes = textChanges(contentChanges, eol !== before.eol);
      const flags = moveFlags(before.flags, changes);
      results.set(document.uri.toString(), { flags, eol });
      if (flags === before.flags) return;
      drawPage(document);
      show(document, flags);
      for (const listener of [...listeners]) listener(document);
    }),
    workspace.onDidCloseTextDocument(clear),
  ];

  return {
    set(page, flags) {
      results.set(page.uri.toString(), { flags, eol: page.eol });
      drawPage(page);
      show(page, flags);
    },
    clear,
    flags(page) {
      return results.get(page.uri.toString())?.flags;
    },
    onDidChange(listener) {
      listeners.add(listener);
      return {
        dispose: () => {
          listeners.delete(listener);
        },
      };
    },
    onDidShow(listener) {
      showing.add(listener);
      return {
        dispose: () => {
          showing.delete(listener);
        },
      };
    },
    dispose() {
      for (const subscription of subscriptions) subscription.dispose();
      results.clear();
      listeners.clear();
      showing.clear();
    },
  };
}
