import { resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  createExampleOpener,
  MAIN_BRANCH_SCHEME,
  type ExampleOpenerOptions,
} from "./open-example.js";
import {
  files,
  focusEditor,
  informationMessages,
  openPage,
  pageListenerCount,
  Range,
  reset,
  shownDocuments,
  showPages,
  TextEditorRevealType,
  Uri,
  ViewColumn,
  window,
  workspace,
} from "./test-support/vscode.js";
import {
  EXAMPLE_FROM_MAIN_MESSAGE,
  EXAMPLE_NOT_OPENED_MESSAGE,
} from "./validate-text.js";
import type { EvidenceExample } from "./worker/messages.js";

type Read = ExampleOpenerOptions["read"];
type Outcome = Awaited<ReturnType<Read>>;

const MAIN = "# Title\n\nPlease log in.\nThen save.\n";
const OWN = resolve("docs/guide.md");

function example(parts: Partial<EvidenceExample> = {}): EvidenceExample {
  return {
    file: "docs/guide.md",
    blob: "abc123",
    line: 2,
    name: "guide.md",
    folder: "docs",
    text: "Please log in.",
    ...parts,
  };
}

function read(text: string, ownCopy: string | undefined): Outcome {
  return { kind: "read", text, ownCopy };
}

function opener(outcome: Outcome | Read) {
  return createExampleOpener({
    read:
      typeof outcome === "function" ? outcome : () => Promise.resolve(outcome),
  });
}

/** An opener with its provider registered, as the extension does. */
function registered(outcome: Outcome | Read) {
  const made = opener(outcome);
  workspace.registerTextDocumentContentProvider(
    MAIN_BRANCH_SCHEME,
    made.provider,
  );
  return made;
}

const messages = () => informationMessages.map(({ message }) => message);
const only = () => {
  const [shown, ...others] = shownDocuments;
  if (shown === undefined || others.length > 0) throw new Error("Not one.");
  return shown;
};
/** The editor that shows the last shown document. */
const shownEditor = () => {
  const found = window.visibleTextEditors.find(
    (editor) => editor.document === shownDocuments.at(-1)?.document,
  );
  if (found === undefined) throw new Error("Not on screen.");
  return found;
};

/** The writer's page, on screen and active. */
function writing() {
  const page = openPage("Please login.\n", "mine.md");
  showPages(page);
  return page;
}

beforeEach(reset);
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("opening an example", () => {
  it("asks for the doc it is from", async () => {
    const ask = vi.fn<Read>(() => Promise.resolve(undefined));
    await opener(ask).open("/repo", example());
    expect(ask).toHaveBeenCalledExactlyOnceWith({
      folder: "/repo",
      file: "docs/guide.md",
      blob: "abc123",
    });
  });

  it("shows the own copy at the line, beside, keeping the writer's page", async () => {
    const page = writing();
    files.set(OWN, `New.\r\n${MAIN.replaceAll("\n", "\r\n")}`);
    await registered(read(MAIN, OWN)).open("/repo", example());
    const { document, options } = only();
    expect(document.uri.toString()).toBe(Uri.file(OWN).toString());
    expect(options).toEqual({
      viewColumn: ViewColumn.Beside,
      preserveFocus: true,
      preview: true,
      selection: new Range(3, 0, 3, 0),
    });
    expect(shownEditor().reveals).toEqual([
      { range: new Range(3, 0, 3, 0), type: TextEditorRevealType.InCenter },
    ]);
    expect(window.activeTextEditor?.document).toBe(page);
    expect(messages()).toEqual([]);
  });

  it("looks in the open page's text, saved or not", async () => {
    files.set(OWN, MAIN);
    const open = openPage(`a\nb\nc\n${MAIN}`, "docs/guide.md");
    await registered(read(MAIN, OWN)).open("/repo", example());
    expect(only().document).toBe(open);
    expect(only().options?.selection).toEqual(new Range(5, 0, 5, 0));
  });

  it.each([
    ["no longer has the line", OWN],
    ["is not there", undefined],
    ["can't be opened", resolve("docs/too-big.md")],
  ])("shows the main branch's text when the copy %s", async (_, ownCopy) => {
    writing();
    files.set(OWN, "Something else.\n");
    await registered(read(MAIN, ownCopy)).open("/repo", example());
    const { document, options } = only();
    expect(document.uri.scheme).toBe("tulis-main");
    expect(document.uri.path).toBe("/main branch/docs/guide.md");
    expect(document.uri.query).toBe("abc123");
    expect(document.getText()).toBe(MAIN);
    expect(options).toEqual({
      viewColumn: ViewColumn.Beside,
      preserveFocus: true,
      preview: true,
      selection: new Range(2, 0, 2, 0),
    });
    expect(shownEditor().reveals).toHaveLength(1);
    expect(messages()).toEqual([EXAMPLE_FROM_MAIN_MESSAGE]);
  });

  it.each([
    "a#b.md",
    "what?.md",
    "50% off.md",
    "%41 b.md",
    "[x](command:y).md",
  ])("shows a doc named %j, and says nothing of it", async (name) => {
    await registered(read(MAIN, undefined)).open(
      "/repo",
      example({ file: `docs/${name}` }),
    );
    expect(only().document.uri.path).toBe(`/main branch/docs/${name}`);
    expect(only().document.getText()).toBe(MAIN);
    expect(messages()).toEqual([EXAMPLE_FROM_MAIN_MESSAGE]);
  });

  it("uses the column that already shows the doc", async () => {
    const mine = openPage("Please login.\n", "mine.md");
    const theirs = openPage(MAIN, "docs/guide.md");
    const other = openPage("Other.\n", "other.md");
    const editors = showPages(mine, other, theirs);
    await registered(read(MAIN, OWN)).open("/repo", example());
    expect(only().column).toBe(3);
    expect(window.visibleTextEditors).toEqual(editors);
    expect(window.activeTextEditor).toBe(editors[0]);
  });

  it("opens beside when only the active column shows the doc", async () => {
    const theirs = openPage(MAIN, "docs/guide.md");
    const [editor] = showPages(theirs);
    focusEditor(editor);
    await registered(read(MAIN, OWN)).open("/repo", example());
    expect(only().column).toBe(ViewColumn.Beside);
  });

  it.each<[string, Outcome, string[]]>([
    ["stopped", { kind: "stopped" }, []],
    ["nothing", undefined, []],
    ["unavailable", { kind: "unavailable" }, [EXAMPLE_NOT_OPENED_MESSAGE]],
    [
      "failed",
      { kind: "failed", problem: "other", errorName: undefined },
      [EXAMPLE_NOT_OPENED_MESSAGE],
    ],
  ])("opens nothing for %s", async (_, outcome, said) => {
    await registered(outcome).open("/repo", example());
    expect(shownDocuments).toEqual([]);
    expect(messages()).toEqual(said);
  });

  it("says it couldn't open, without the error, when something throws", async () => {
    const failing = () => Promise.reject(new Error("[x](command:y)"));
    await registered(failing).open("/repo", example());
    // With no provider, the main branch's text can't be opened.
    reset();
    await opener(read(MAIN, undefined)).open("/repo", example());
    expect(shownDocuments).toEqual([]);
    expect(messages()).toEqual([EXAMPLE_NOT_OPENED_MESSAGE]);
  });

  it.each(["answers", "fails", "has no text"])(
    "opens only the last of two quick clicks, when the first one %s later",
    async (first) => {
      let finish = (): void => undefined;
      const ask: Read = ({ file }) =>
        file === "docs/guide.md"
          ? new Promise((done, fail) => {
              finish = () => {
                if (first === "fails") fail(new Error("no"));
                else if (first === "has no text") done({ kind: "unavailable" });
                else done(read(MAIN, undefined));
              };
            })
          : Promise.resolve(read(MAIN, undefined));
      const made = registered(ask);
      const slow = made.open("/repo", example());
      await made.open("/repo", example({ file: "b.md" }));
      finish();
      await slow;
      expect(only().document.uri.path).toBe("/main branch/b.md");
      expect(messages()).toEqual([EXAMPLE_FROM_MAIN_MESSAGE]);
    },
  );

  it.each([
    ["the own copy", OWN],
    ["the main branch's text", undefined],
  ])("drops a click overtaken while %s opens", async (_, ownCopy) => {
    files.set(OWN, MAIN);
    const made = registered(({ file }) =>
      Promise.resolve(
        file === "docs/guide.md" ? read(MAIN, ownCopy) : { kind: "stopped" },
      ),
    );
    const open = workspace.openTextDocument.bind(workspace);
    const spy = vi
      .spyOn(workspace, "openTextDocument")
      .mockImplementationOnce(async (uri) => {
        await made.open("/repo", example({ file: "b.md" }));
        return open(uri);
      });
    await made.open("/repo", example());
    expect(shownDocuments).toEqual([]);
    expect(messages()).toEqual([]);
    spy.mockRestore();
  });

  it("opens nothing once disposed", async () => {
    const made = registered(read(MAIN, undefined));
    const opened = made.open("/repo", example());
    made.dispose();
    await opened;
    expect(shownDocuments).toEqual([]);
  });
});

describe("the main branch's text", () => {
  /** What the provider gives for an address. */
  function given(made: ReturnType<typeof opener>, uri: Uri): unknown {
    const provider: {
      provideTextDocumentContent(uri: Uri, token: unknown): unknown;
    } = made.provider;
    return provider.provideTextDocumentContent(uri, undefined);
  }

  const address = (blob: string) =>
    Uri.from({
      scheme: MAIN_BRANCH_SCHEME,
      path: "/main branch/docs/guide.md",
      query: blob,
    });

  async function openBlobs(
    made: ReturnType<typeof opener>,
    ...blobs: string[]
  ): Promise<void> {
    for (const blob of blobs) await made.open("/repo", example({ blob }));
  }

  const byBlob: Read = ({ blob }) =>
    Promise.resolve(read(`text ${blob}`, undefined));

  it("is given for its exact address only", async () => {
    const made = registered(byBlob);
    await openBlobs(made, "a");
    expect(given(made, address("a"))).toBe("text a");
    expect(given(made, address("b"))).toBe("");
    const elsewhere = Uri.from({
      scheme: MAIN_BRANCH_SCHEME,
      path: "/main branch/docs/other.md",
      query: "a",
    });
    expect(given(made, elsewhere)).toBe("");
  });

  it("is held for the last 20 opened", async () => {
    const made = registered(byBlob);
    const blobs = Array.from({ length: 20 }, (_, index) => String(index));
    // Opening the first one again makes the second the oldest.
    await openBlobs(made, ...blobs, "0", "new");
    expect(given(made, address("1"))).toBe("");
    for (const blob of ["0", "2", "19", "new"]) {
      expect(given(made, address(blob))).toBe(`text ${blob}`);
    }
  });

  /** The page as VS Code brings it back after a restart: open and empty. */
  async function restored(made: ReturnType<typeof opener>, blob: string) {
    const page = await workspace.openTextDocument(address(blob));
    expect(given(made, address(blob))).toBe("");
    expect(page.getText()).toBe("");
    return page;
  }

  it("fills a tab from before a restart, then goes to the line", async () => {
    const made = registered(read(MAIN, undefined));
    const page = await restored(made, "abc123");
    const textWhenShown: string[] = [];
    vi.spyOn(window, "showTextDocument").mockImplementationOnce(
      (document, where) => {
        textWhenShown.push(document.getText());
        return window.showTextDocument(document, where);
      },
    );
    await made.open("/repo", example());
    expect(textWhenShown).toEqual([MAIN]);
    expect(only().document).toBe(page);
    expect(only().options?.selection).toEqual(new Range(2, 0, 2, 0));
    expect(messages()).toEqual([EXAMPLE_FROM_MAIN_MESSAGE]);
    expect(pageListenerCount()).toBe(0);
  });

  it("does not wait for ever for an empty tab to fill", async () => {
    vi.useFakeTimers();
    const made = opener(read(MAIN, undefined));
    // Registered without the event, so that nothing fills the tab.
    workspace.registerTextDocumentContentProvider(MAIN_BRANCH_SCHEME, {
      provideTextDocumentContent: () => "",
    });
    await restored(made, "abc123");
    const opened = made.open("/repo", example());
    await vi.advanceTimersByTimeAsync(1_000);
    await opened;
    expect(shownDocuments).toHaveLength(1);
    expect(pageListenerCount()).toBe(0);
  });

  it("drops a click overtaken while its tab fills", async () => {
    const made = registered(({ file }) =>
      Promise.resolve(
        file === "docs/guide.md"
          ? read(MAIN, undefined)
          : { kind: "stopped" as const },
      ),
    );
    await restored(made, "abc123");
    const filling = workspace.onDidChangeTextDocument(() => {
      void made.open("/repo", example({ file: "b.md" }));
    });
    await made.open("/repo", example());
    filling.dispose();
    expect(shownDocuments).toEqual([]);
    expect(messages()).toEqual([]);
  });

  it("is let go once disposed", async () => {
    const made = registered(byBlob);
    const heard = vi.fn();
    made.provider.onDidChange?.(heard);
    await openBlobs(made, "a");
    expect(heard).toHaveBeenCalledOnce();
    made.dispose();
    expect(given(made, address("a"))).toBe("");
    await openBlobs(made, "b");
    expect(heard).toHaveBeenCalledOnce();
  });
});
