// Opening the doc an example is from, beside the writer's page: the writer's
// own copy where it still holds the line, or else the main branch's text.
import {
  EventEmitter,
  Range,
  TextEditorRevealType,
  Uri,
  ViewColumn,
  window,
  workspace,
  type TextDocument,
  type TextDocumentContentProvider,
} from "vscode";
import { findExampleLine } from "./example-line.js";
import {
  EXAMPLE_FROM_MAIN_MESSAGE,
  EXAMPLE_NOT_OPENED_MESSAGE,
} from "./validate-text.js";
import { tell } from "./validate.js";
import type { EvidenceExample, ExampleOutcome } from "./worker/messages.js";

/** The scheme of the main branch's read-only text. */
export const MAIN_BRANCH_SCHEME = "tulis-main";

// How many of the last opened texts are held for their tabs.
const KEPT_TEXTS = 20;
// The longest wait for VS Code to fill a page that was open but empty.
const FILL_LIMIT_MS = 1_000;
const LINE_BREAKS = /\r\n|\r|\n/;

export interface ExampleRead {
  readonly folder: string;
  readonly file: string;
  readonly blob: string;
}

export interface ExampleOpenerOptions {
  readonly read: (
    request: ExampleRead,
  ) => Promise<ExampleOutcome | { readonly kind: "stopped" } | undefined>;
}

export interface ExampleOpener {
  /** Gives the text of the main branch's docs that were opened. */
  readonly provider: TextDocumentContentProvider;
  open(folder: string, example: EvidenceExample): Promise<void>;
  dispose(): void;
}

/** Shows a line without taking the cursor out of the writer's page. */
async function show(document: TextDocument, line: number): Promise<void> {
  const address = document.uri.toString();
  // A doc that is already on screen elsewhere is not opened a second time.
  const shown = window.visibleTextEditors.find(
    (editor) =>
      editor !== window.activeTextEditor &&
      editor.document.uri.toString() === address,
  );
  const place = new Range(line, 0, line, 0);
  const editor = await window.showTextDocument(document, {
    viewColumn: shown?.viewColumn ?? ViewColumn.Beside,
    preserveFocus: true,
    preview: true,
    selection: place,
  });
  editor.revealRange(place, TextEditorRevealType.InCenter);
}

/** The writer's copy, or undefined when VS Code can't open it. */
async function openCopy(path: string): Promise<TextDocument | undefined> {
  try {
    return await workspace.openTextDocument(Uri.file(path));
  } catch {
    return undefined;
  }
}

/**
 * Waits until an empty page has its text. VS Code fills a page that is already
 * open a moment after it opens, and an empty one has no line to go to.
 */
async function filled(document: TextDocument): Promise<void> {
  if (document.getText() !== "") return;
  await new Promise<void>((resolve) => {
    const done = (): void => {
      clearTimeout(timer);
      changes.dispose();
      resolve();
    };
    const timer = setTimeout(done, FILL_LIMIT_MS);
    const changes = workspace.onDidChangeTextDocument((event) => {
      if (event.document === document && document.getText() !== "") done();
    });
  });
}

export function createExampleOpener({
  read,
}: ExampleOpenerOptions): ExampleOpener {
  // By address, the oldest first.
  const texts = new Map<string, string>();
  const changed = new EventEmitter<Uri>();
  // Goes up with each click, so an earlier one can tell it was overtaken.
  let clicks = 0;

  function hold(uri: Uri, text: string): void {
    const address = uri.toString();
    texts.delete(address);
    texts.set(address, text);
    for (const oldest of texts.keys()) {
      if (texts.size <= KEPT_TEXTS) break;
      texts.delete(oldest);
    }
    // A tab that VS Code brought back after a restart is open but empty, and is
    // filled only when it hears of new text.
    changed.fire(uri);
  }

  async function openAs(
    click: number,
    folder: string,
    { file, blob, line }: EvidenceExample,
  ): Promise<void> {
    const overtaken = (): boolean => click !== clicks;
    const outcome = await read({ folder, file, blob });
    if (overtaken() || outcome === undefined || outcome.kind === "stopped") {
      return;
    }
    if (outcome.kind !== "read") {
      tell(EXAMPLE_NOT_OPENED_MESSAGE);
      return;
    }
    const { text, ownCopy } = outcome;
    const own = ownCopy === undefined ? undefined : await openCopy(ownCopy);
    if (overtaken()) return;
    if (own !== undefined) {
      // The open page's text, which may not be saved yet, is what counts.
      const found = findExampleLine(
        own.getText().split(LINE_BREAKS),
        text.split(LINE_BREAKS),
        line,
      );
      if (found !== undefined) {
        await show(own, found);
        return;
      }
    }
    // The name ends the path, so that the tab shows it.
    const uri = Uri.from({
      scheme: MAIN_BRANCH_SCHEME,
      path: `/main branch/${file}`,
      query: blob,
    });
    hold(uri, text);
    const main = await workspace.openTextDocument(uri);
    if (text !== "") await filled(main);
    if (overtaken()) return;
    await show(main, line);
    if (!overtaken()) tell(EXAMPLE_FROM_MAIN_MESSAGE);
  }

  return {
    provider: {
      onDidChange: changed.event,
      provideTextDocumentContent: (uri) => texts.get(uri.toString()) ?? "",
    },
    async open(folder, example) {
      clicks += 1;
      const click = clicks;
      try {
        await openAs(click, folder, example);
      } catch {
        // The error is not shown or logged: it can hold a path or a doc's text.
        if (click === clicks) tell(EXAMPLE_NOT_OPENED_MESSAGE);
      }
    },
    dispose() {
      clicks += 1;
      texts.clear();
      changed.dispose();
    },
  };
}
