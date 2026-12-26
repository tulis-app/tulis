import { resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { TextDocument } from "vscode";
import { createEvidenceSource } from "./evidence-source.js";
import {
  createFlagPanel,
  type FlagPanel,
  type FlagSource,
} from "./flag-panel.js";
import { makeFlag } from "./test-support/flags.js";
import {
  closePage,
  commands,
  createWebviewView,
  executed,
  focusEditor,
  moveCursor,
  openPage,
  pageListenerCount,
  Range,
  reset,
  Selection,
  shownDocuments,
  showPages,
  TextEditorRevealType,
  Uri,
  window,
  type Disposable,
  type FakeDocument,
  type FakeEditor,
  type FakeWebviewView,
  type WebviewViewRecord,
} from "./test-support/vscode.js";
import type { PageFlag } from "./worker/messages.js";

// The same list each time, as the validator gives it.
const NO_NOTES: readonly string[] = [];

/** createFlagPanel, taking the stand-in's kinds of value. */
interface TestPanel extends Pick<FlagPanel, "start" | "show" | "dispose"> {
  readonly provider: Provider;
}

interface Provider {
  resolveWebviewView(
    view: FakeWebviewView,
    context: unknown,
    token: unknown,
  ): unknown;
}

const panels: { create(extensionUri: Uri): TestPanel } = {
  create: createFlagPanel,
};

const EXTENSION = new Uri("file", resolve("installed/tulis"));
const PANEL_FOLDER = resolve("installed/tulis/dist/bundle/panel");

const TEXT = "Secret words here.\nThen save your work.\n";

function flag(
  line: number,
  from: number,
  to: number,
  parts: Partial<PageFlag> = {},
): PageFlag {
  return makeFlag({
    start: { line, character: from },
    end: { line, character: to },
    ...parts,
  });
}

const FIRST = flag(0, 0, 6);
const SECOND = flag(1, 5, 9, {
  level: "hint",
  details: {
    name: "Wording: save",
    youWrote: '"save"',
    target: { kind: "suggestion", text: '"keep"' },
    usedIn: undefined,
  },
});
const BOTH = [FIRST, SECOND];

/** A source whose answers the test sets. */
function createSource() {
  const flags = new Map<string, readonly PageFlag[]>();
  const statuses = new Map<string, string>();
  const listeners = new Set<() => void>();
  return {
    evidence: createEvidenceSource(() => Promise.resolve(undefined)),
    openExample: () => Promise.resolve(),
    dismiss: () => Promise.resolve(),
    chooseTerm: () => Promise.resolve(),
    fixes: {
      // One tick for each flag with a fix, which is enough for the panel.
      fixCount: (_page: TextDocument, found: readonly PageFlag[]) =>
        found.filter(({ fix }) => fix.kind === "edits").length,
      review: vi.fn<FlagSource["fixes"]["review"]>(() => Promise.resolve()),
      applied: vi.fn<FlagSource["fixes"]["applied"]>(),
    },
    pairs: { show: () => undefined, answer: () => Promise.resolve() },
    flags: (page: TextDocument) => flags.get(page.uri.toString()),
    status: (page: TextDocument) => statuses.get(page.uri.toString()),
    notes: () => NO_NOTES,
    onDidChange(listener: () => void): Disposable {
      listeners.add(listener);
      return {
        dispose: () => {
          listeners.delete(listener);
        },
      };
    },
    set(
      page: FakeDocument,
      found: readonly PageFlag[] | undefined,
      status?: string,
    ): void {
      const address = page.uri.toString();
      if (found === undefined) flags.delete(address);
      else flags.set(address, found);
      if (status === undefined) statuses.delete(address);
      else statuses.set(address, status);
      for (const listener of [...listeners]) listener();
    },
    listenerCount: () => listeners.size,
  };
}

const STATUS = "Tulis: 2 flags (1 strong, 1 hint)";
const SUMMARY = "2 flags (1 strong, 1 hint)";
const PAUSED = "Tulis is paused until you trust this folder.";
const NO_PAGE = "Open a Markdown or MDX page first, then run Validate.";
const RUN_VALIDATE = "Run Validate first.";

let panel: TestPanel;
let source: ReturnType<typeof createSource>;

function open(name = "docs/guide.md"): FakeEditor {
  const [editor] = showPages(openPage(TEXT, name));
  if (editor === undefined) throw new Error("No editor.");
  return editor;
}

function resolveView(record = createWebviewView()): WebviewViewRecord {
  panel.provider.resolveWebviewView(record.view, {}, {});
  return record;
}

/** A view whose page has loaded. */
function loaded(): WebviewViewRecord {
  const record = resolveView();
  record.receive({ kind: "ready" });
  return record;
}

/** A page with two flags, listed in a loaded view. */
function listed(found: readonly PageFlag[] = BOTH) {
  const editor = open();
  source.set(editor.document, found, STATUS);
  panel.start(source);
  const record = loaded();
  record.posted.length = 0;
  record.receive({ kind: "ready" });
  return { editor, record };
}

/** Lets the gathered changes be shown. */
function gather(): void {
  vi.advanceTimersByTime(50);
}

async function choose(
  record: WebviewViewRecord,
  index: number,
  list = lastList(record),
): Promise<void> {
  record.receive({ kind: "go", list, index });
  await vi.advanceTimersByTimeAsync(0);
}

function lastList(record: WebviewViewRecord): number {
  for (const message of [...record.posted].reverse()) {
    if (
      typeof message === "object" &&
      message !== null &&
      "list" in message &&
      typeof message.list === "number"
    ) {
      return message.list;
    }
  }
  throw new Error("No list was sent.");
}

const said = (text: string) => ({ kind: "message", text });

/** What was posted about the list, without the open flag's evidence. */
function about(record: WebviewViewRecord): unknown[] {
  return record.posted.filter(
    (message) =>
      typeof message !== "object" ||
      message === null ||
      !("kind" in message) ||
      message.kind !== "evidence",
  );
}

beforeEach(() => {
  reset();
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  panel = panels.create(EXTENSION);
  source = createSource();
});

afterEach(() => {
  panel.dispose();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("what the panel shows", () => {
  it("says Tulis is paused until it is started", () => {
    open();
    const record = loaded();
    expect(about(record)).toEqual([said(PAUSED)]);
    panel.start(source);
    gather();
    expect(about(record)).toEqual([said(PAUSED), said(RUN_VALIDATE)]);
  });

  it("asks for a page when there is none", () => {
    panel.start(source);
    expect(about(loaded())).toEqual([said(NO_PAGE)]);
  });

  it.each(["notes.txt", "code.ts"])("asks for a page on %s", (name) => {
    open(name);
    panel.start(source);
    expect(about(loaded())).toEqual([said(NO_PAGE)]);
  });

  it("lists the flags of an MDX page", () => {
    const editor = open("docs/guide.mdx");
    source.set(editor.document, BOTH, STATUS);
    panel.start(source);
    expect(about(loaded())).toMatchObject([
      { kind: "flags", page: "guide.mdx" },
    ]);
  });

  it("says how a first check is going", () => {
    const editor = open();
    source.set(editor.document, undefined, "Tulis: checking...");
    panel.start(source);
    expect(about(loaded())).toEqual([said("Checking...")]);
  });

  it("lists each flag with its words and place", () => {
    const editor = open();
    source.set(editor.document, BOTH, STATUS);
    panel.start(source);
    expect(about(loaded())).toEqual([
      {
        kind: "flags",
        list: 1,
        page: "guide.md",
        summary: SUMMARY,
        note: undefined,
        notes: [],
        current: 0,
        flags: [
          {
            name: "Wording: Login (verb)",
            about: "Strong · line 1",
            rows: [
              { label: "You wrote", text: '"login"' },
              { label: "House style", text: '"log in"' },
              { label: "Used in", text: "5 of 5 docs" },
            ],
          },
          {
            name: "Wording: save",
            about: "Hint · line 2",
            rows: [
              { label: "You wrote", text: '"save"' },
              { label: "Suggestion", text: '"keep"' },
            ],
          },
        ],
      },
    ]);
  });

  it("sends an empty list, and no summary without a status", () => {
    const editor = open();
    source.set(editor.document, []);
    panel.start(source);
    expect(about(loaded())).toEqual([
      {
        kind: "flags",
        list: 1,
        page: "guide.md",
        summary: "",
        note: undefined,
        notes: [],
        flags: [],
        current: undefined,
      },
    ]);
  });

  it.each([
    [1_000, undefined],
    [1_234, "Showing the first 1,000 of 1,234 flags."],
  ])("lists at most 1,000 of %i flags", (count, note) => {
    const editor = open();
    const many = Array.from({ length: count }, () => flag(1, 0, 4));
    source.set(editor.document, many, STATUS);
    panel.start(source);
    const [message] = loaded().posted;
    expect(message).toMatchObject({ note });
    expect(message).toHaveProperty("flags.length", 1_000);
    expect(message).not.toHaveProperty("flags.1000");
  });

  it("cuts a long file name", () => {
    const editor = open(`docs/${"a".repeat(1_200)}.md`);
    source.set(editor.document, BOTH, STATUS);
    panel.start(source);
    expect(about(loaded())).toMatchObject([{ page: "a".repeat(1_000) }]);
  });

  it.each<[number, number, number | undefined]>([
    [0, 3, 0],
    [0, 6, 0],
    [1, 5, 1],
    [1, 0, undefined],
  ])("marks the flag at line %i, place %i", (line, character, current) => {
    const editor = open();
    editor.selection = new Selection(line, character, line, character);
    source.set(editor.document, BOTH, STATUS);
    panel.start(source);
    expect(about(loaded())).toMatchObject([{ current }]);
  });

  it("marks the first of two flags at the cursor", () => {
    const editor = open();
    source.set(editor.document, [SECOND, FIRST, flag(0, 0, 3)], STATUS);
    panel.start(source);
    expect(about(loaded())).toMatchObject([{ current: 1 }]);
  });
});

describe("keeping the panel up to date", () => {
  it("gathers changes, at most once in 50 ms", () => {
    const { editor, record } = listed();
    record.posted.length = 0;
    source.set(editor.document, [FIRST], STATUS);
    vi.advanceTimersByTime(30);
    source.set(editor.document, [SECOND], STATUS);
    vi.advanceTimersByTime(19);
    expect(about(record)).toEqual([]);
    vi.advanceTimersByTime(1);
    expect(about(record)).toMatchObject([
      { kind: "flags", flags: [{ name: "Wording: save" }] },
    ]);
  });

  it("answers ready at once", () => {
    const { record } = listed();
    record.posted.length = 0;
    record.receive({ kind: "ready" });
    expect(about(record)).toMatchObject([{ kind: "flags" }]);
  });

  it("sends everything after every ready, with a new list number", () => {
    const { record } = listed();
    record.receive({ kind: "ready" });
    expect(about(record)).toMatchObject([
      { kind: "flags", list: 2 },
      { kind: "flags", list: 3 },
    ]);
  });

  it("sends nothing when nothing changed", () => {
    const { editor, record } = listed();
    record.posted.length = 0;
    source.set(editor.document, BOTH, STATUS);
    gather();
    expect(about(record)).toEqual([]);
  });

  it("does not say the same words twice", () => {
    open();
    panel.start(source);
    const record = loaded();
    focusEditor(undefined);
    gather();
    focusEditor(undefined);
    gather();
    expect(about(record)).toEqual([said(RUN_VALIDATE), said(NO_PAGE)]);
  });

  it("sends only the flag at the cursor when the cursor moves", () => {
    const { editor, record } = listed();
    const list = lastList(record);
    record.posted.length = 0;
    moveCursor(editor, 1, 6);
    gather();
    moveCursor(editor, 1, 7);
    gather();
    moveCursor(editor, 1, 0);
    gather();
    expect(about(record)).toEqual([
      { kind: "current", list, current: 1 },
      { kind: "current", list, current: undefined },
    ]);
  });

  it("ignores the cursor of an editor that is not active", () => {
    const first = openPage(TEXT, "docs/guide.md");
    const [active, beside] = showPages(first, openPage(TEXT, "docs/other.md"));
    if (active === undefined || beside === undefined) throw new Error("Two.");
    source.set(first, BOTH, STATUS);
    panel.start(source);
    loaded();
    gather();
    // Past the wait before examples are asked for.
    vi.advanceTimersByTime(200);
    moveCursor(beside, 1, 6);
    expect(vi.getTimerCount()).toBe(0);
    moveCursor(active, 1, 6);
    expect(vi.getTimerCount()).toBe(1);
  });

  it.each<[string, readonly PageFlag[], string]>([
    ["the flags", [...BOTH], STATUS],
    ["the summary", BOTH, "Tulis: checking..."],
  ])("sends a new list when %s change", (_name, flags, status) => {
    const { editor, record } = listed();
    const list = lastList(record);
    record.posted.length = 0;
    source.set(editor.document, flags, status);
    gather();
    expect(about(record)).toMatchObject([{ kind: "flags", list: list + 1 }]);
  });

  it("sends a new list for another page", () => {
    const { record } = listed();
    record.posted.length = 0;
    const other = openPage(TEXT, "docs/other.md");
    source.set(other, BOTH, STATUS);
    showPages(other);
    gather();
    expect(about(record)).toMatchObject([{ kind: "flags", page: "other.md" }]);
  });

  it("sends nothing before the page is ready", () => {
    const editor = open();
    panel.start(source);
    const record = resolveView();
    source.set(editor.document, BOTH, STATUS);
    gather();
    expect(about(record)).toEqual([]);
  });

  it("sends nothing while hidden, and everything when ready again", () => {
    const { editor, record } = listed();
    record.posted.length = 0;
    record.setVisible(false);
    source.set(editor.document, [FIRST], STATUS);
    gather();
    moveCursor(editor, 1, 6);
    gather();
    // A message that was on its way when the view was hidden.
    record.receive({ kind: "ready" });
    record.setVisible(true);
    source.set(editor.document, [SECOND], STATUS);
    gather();
    expect(about(record)).toEqual([]);
    record.receive({ kind: "ready" });
    expect(about(record)).toMatchObject([{ kind: "flags" }]);
  });

  it("can be shown again after its view is closed", () => {
    const { editor, record } = listed();
    record.posted.length = 0;
    record.dispose();
    source.set(editor.document, [FIRST], STATUS);
    gather();
    expect(about(record)).toEqual([]);
    expect(record.listenerCount()).toBe(0);
    expect(pageListenerCount()).toBe(0);
    expect(about(loaded())).toMatchObject([
      { kind: "flags", flags: [{ about: "Strong · line 1" }] },
    ]);
  });

  it("leaves an earlier view alone once there is a new one", () => {
    const { editor, record } = listed();
    record.posted.length = 0;
    const next = loaded();
    source.set(editor.document, [FIRST], STATUS);
    gather();
    expect(record.listenerCount()).toBe(0);
    expect(about(record)).toEqual([]);
    expect(about(next)).toHaveLength(2);
  });

  it("stops listening when it is closed", () => {
    const { editor, record } = listed();
    record.posted.length = 0;
    moveCursor(editor, 1, 6);
    panel.dispose();
    expect(vi.getTimerCount()).toBe(0);
    expect(record.listenerCount()).toBe(0);
    expect(pageListenerCount()).toBe(0);
    expect(source.listenerCount()).toBe(0);
    expect(about(record)).toEqual([]);
  });
});

describe("the badge", () => {
  it("counts all the flags of the active page", () => {
    const editor = open();
    const many = Array.from({ length: 1_234 }, () => flag(1, 0, 4));
    source.set(editor.document, many, STATUS);
    panel.start(source);
    const record = resolveView();
    expect(record.view.badge).toEqual({ value: 1_234, tooltip: SUMMARY });
  });

  it("is kept up to date while the view is hidden", () => {
    const { editor, record } = listed();
    record.setVisible(false);
    source.set(editor.document, [FIRST], "Tulis: 1 flag (1 strong)");
    gather();
    expect(record.view.badge).toEqual({
      value: 1,
      tooltip: "1 flag (1 strong)",
    });
  });

  it.each<[string, (page: FakeDocument) => void]>([
    [
      "there are no flags",
      (page) => {
        source.set(page, [], "Tulis: no flags left");
      },
    ],
    [
      "there is no result",
      (page) => {
        source.set(page, undefined);
      },
    ],
    [
      "there is no page",
      () => {
        focusEditor(undefined);
      },
    ],
  ])("goes when %s", (_name, change) => {
    const { editor, record } = listed();
    expect(record.view.badge).toBeDefined();
    change(editor.document);
    gather();
    expect(record.view.badge).toBeUndefined();
  });
});

describe("going to a chosen flag", () => {
  function place(editor: FakeEditor) {
    const { line, character } = editor.selection.active;
    return [line, character];
  }

  it("moves the cursor there, with focus, and shows what it says", async () => {
    const { editor, record } = listed();
    const focus = vi.spyOn(window, "showTextDocument");
    await choose(record, 1);
    expect(focus.mock.calls).toEqual([[editor.document, 1]]);
    expect(window.activeTextEditor).toBe(editor);
    expect(place(editor)).toEqual([1, 5]);
    expect(editor.reveals).toEqual([
      {
        range: new Range(1, 5, 1, 9),
        type: TextEditorRevealType.InCenterIfOutsideViewport,
      },
    ]);
    expect(executed).toEqual([
      {
        id: "editor.action.showHover",
        args: [{ focus: "noAutoFocus" }],
      },
    ]);
  });

  it("uses the column the page is shown in", async () => {
    const page = openPage(TEXT, "docs/guide.md");
    const other = openPage(TEXT, "docs/other.md");
    const [beside, shown] = showPages(other, page);
    if (shown === undefined) throw new Error("No editor.");
    focusEditor(shown);
    source.set(page, BOTH, STATUS);
    panel.start(source);
    const record = loaded();
    // The writer moves on before the panel has caught up.
    focusEditor(beside);
    await choose(record, 1);
    expect(shownDocuments).toEqual([{ document: page, column: 2 }]);
    expect(place(shown)).toEqual([1, 5]);
  });

  it("stays in the active editor when the page is on screen twice", async () => {
    const page = openPage(TEXT, "docs/guide.md");
    const [, second] = showPages(page, page);
    if (second === undefined) throw new Error("No editor.");
    focusEditor(second);
    source.set(page, BOTH, STATUS);
    panel.start(source);
    await choose(loaded(), 1);
    expect(shownDocuments).toEqual([{ document: page, column: 2 }]);
    expect(place(second)).toEqual([1, 5]);
  });

  it("opens a page that is no longer on screen", async () => {
    const { editor, record } = listed();
    showPages(openPage(TEXT, "docs/other.md"));
    await choose(record, 1);
    expect(shownDocuments).toEqual([
      { document: editor.document, column: undefined },
    ]);
    expect(window.activeTextEditor?.document).toBe(editor.document);
    expect(executed).toHaveLength(1);
  });

  it("does nothing for a page that is closed", async () => {
    const { editor, record } = listed();
    showPages();
    closePage(editor.document);
    await choose(record, 1);
    expect(shownDocuments).toEqual([]);
    expect(executed).toEqual([]);
  });

  async function refused(record: WebviewViewRecord): Promise<void> {
    await vi.advanceTimersByTimeAsync(50);
    expect(shownDocuments).toEqual([]);
    expect(executed).toEqual([]);
    expect(record.view.badge).toBeDefined();
  }

  it("refuses a list that is not the last one", async () => {
    const { record } = listed();
    const old = lastList(record);
    record.receive({ kind: "ready" });
    await choose(record, 0, old);
    await refused(record);
    await choose(record, 0, lastList(record) + 1);
    await refused(record);
  });

  it.each([-1, 2, 1.5, 1_000])("refuses the place %s", async (index) => {
    const { record } = listed();
    await choose(record, index);
    await refused(record);
  });

  it("refuses a place past the most that are listed", async () => {
    const many = Array.from({ length: 1_001 }, () => flag(1, 0, 4));
    const { record } = listed(many);
    await choose(record, 1_000);
    await refused(record);
    await choose(record, 999);
    expect(shownDocuments).toHaveLength(1);
  });

  it("only refreshes when the flags have moved since", async () => {
    const { editor, record } = listed();
    const old = lastList(record);
    source.set(editor.document, [...BOTH], STATUS);
    record.posted.length = 0;
    await choose(record, 0, old);
    expect(shownDocuments).toEqual([]);
    gather();
    expect(about(record)).toMatchObject([{ kind: "flags", list: old + 1 }]);
  });

  it("leaves the cursor when the flags move while the page is shown", async () => {
    const { editor, record } = listed();
    record.receive({ kind: "go", list: lastList(record), index: 1 });
    source.set(editor.document, [...BOTH], STATUS);
    await vi.advanceTimersByTimeAsync(0);
    expect(shownDocuments).toHaveLength(1);
    expect(place(editor)).toEqual([0, 0]);
    expect(executed).toEqual([]);
  });

  it("leaves the cursor when Tulis is closed while the page is shown", async () => {
    const { editor, record } = listed();
    record.receive({ kind: "go", list: lastList(record), index: 1 });
    panel.dispose();
    await vi.advanceTimersByTimeAsync(0);
    expect(place(editor)).toEqual([0, 0]);
    expect(executed).toEqual([]);
  });

  it("refuses a click once the view was hidden", async () => {
    const { record } = listed();
    const list = lastList(record);
    record.setVisible(false);
    await choose(record, 0, list);
    expect(shownDocuments).toEqual([]);
  });

  it.each<[string, unknown]>([
    ["nothing", undefined],
    ["text", "go"],
    ["no kind", { list: 2, index: 0 }],
    ["an unknown kind", { kind: "open", list: 2, index: 0 }],
    ["a list as text", { kind: "go", list: "2", index: 0 }],
    ["a place as text", { kind: "go", list: 2, index: "0" }],
    ["no place", { kind: "go", list: 2 }],
  ])("ignores a message that is %s", async (_name, message) => {
    const { record } = listed();
    // The messages name the last list, so only their form is wrong.
    expect(lastList(record)).toBe(2);
    record.posted.length = 0;
    record.receive(message);
    await vi.advanceTimersByTimeAsync(50);
    expect(about(record)).toEqual([]);
    expect(shownDocuments).toEqual([]);
    expect(executed).toEqual([]);
  });

  // In these two, a rejection that nothing catches fails the test run.
  it("goes on when a message can't be delivered", async () => {
    const { record } = listed();
    record.view.webview.postMessage = () => Promise.reject(new Error(TEXT));
    record.receive({ kind: "ready" });
    await vi.advanceTimersByTimeAsync(0);
    expect(record.view.badge).toBeDefined();
  });

  it("says nothing when the page can't be shown", async () => {
    const { record } = listed();
    vi.spyOn(window, "showTextDocument").mockRejectedValue(new Error(TEXT));
    record.posted.length = 0;
    await choose(record, 0, 2);
    expect(executed).toEqual([]);
    expect(about(record)).toEqual([]);
  });
});

describe("the view's page", () => {
  function nonceIn(html: string): string {
    const found = /'nonce-([^']*)'/.exec(html)?.[1];
    if (found === undefined) throw new Error("No nonce.");
    return found;
  }

  it("is a constant page with a strict policy", () => {
    open();
    const { view } = resolveView();
    const { html } = view.webview;
    const nonce = nonceIn(html);
    expect(nonce).toMatch(/^[0-9a-f-]{36}$/);
    const address = (file: string) =>
      new Uri("webview", resolve(PANEL_FOLDER, file)).toString();
    expect(html).toBe(`<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src https://webview.test; script-src 'nonce-${nonce}'; base-uri 'none'; form-action 'none'">
<title>Tulis</title>
<link rel="stylesheet" href="${address("panel.css")}">
</head>
<body><main id="panel"></main><script nonce="${nonce}" src="${address("panel.js")}"></script></body>
</html>
`);
  });

  it("may run only the panel's own script, from its own folder", () => {
    const { view } = resolveView();
    const { localResourceRoots, ...options } = view.webview.options;
    expect(options).toEqual({
      enableScripts: true,
      enableForms: false,
      enableCommandUris: false,
    });
    expect(localResourceRoots?.map(({ fsPath }) => fsPath)).toEqual([
      PANEL_FOLDER,
    ]);
  });

  it("never holds words from a page", () => {
    const { record } = listed();
    const { html } = record.view.webview;
    expect(html).not.toMatch(/Secret|login|guide|Wording/);
  });

  it("has a new nonce each time", () => {
    const record = resolveView();
    const first = nonceIn(record.view.webview.html);
    resolveView(record);
    const second = nonceIn(record.view.webview.html);
    const third = nonceIn(resolveView().view.webview.html);
    expect(new Set([first, second, third]).size).toBe(3);
  });
});

describe("showing the panel", () => {
  /** What the promise has answered so far. */
  function watch(promise: Promise<boolean>): { answer: boolean | undefined } {
    const seen: { answer: boolean | undefined } = { answer: undefined };
    void promise.then((answer) => {
      seen.answer = answer;
    });
    return seen;
  }

  const pass = (ms = 0) => vi.advanceTimersByTimeAsync(ms);

  it("opens the view and waits for its page", async () => {
    const seen = watch(panel.show());
    await pass();
    expect(executed).toEqual([{ id: "tulis.flags.focus", args: [] }]);
    const record = resolveView();
    await pass();
    expect(seen.answer).toBeUndefined();
    record.receive({ kind: "ready" });
    await pass();
    expect(seen.answer).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("answers at once when the page is ready already", async () => {
    loaded();
    const seen = watch(panel.show());
    await pass();
    expect(executed).toHaveLength(1);
    expect(seen.answer).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("waits again for a page that was hidden", async () => {
    const record = loaded();
    record.setVisible(false);
    const seen = watch(panel.show());
    // A message that was on its way when the view was hidden.
    record.receive({ kind: "ready" });
    await pass();
    expect(seen.answer).toBeUndefined();
    record.setVisible(true);
    record.receive({ kind: "ready" });
    await pass();
    expect(seen.answer).toBe(true);
  });

  it("answers everyone who is waiting", async () => {
    const first = watch(panel.show());
    const second = watch(panel.show());
    // Past the command, so that only the page's message can answer.
    await pass();
    resolveView().receive({ kind: "ready" });
    await pass();
    expect([first.answer, second.answer]).toEqual([true, true]);
  });

  it("gives up after 5 seconds", async () => {
    const seen = watch(panel.show());
    await pass(4_999);
    expect(seen.answer).toBeUndefined();
    await pass(1);
    expect(seen.answer).toBe(false);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("answers false when the view can't be opened", async () => {
    vi.spyOn(commands, "executeCommand").mockRejectedValue(new Error("no"));
    const seen = watch(panel.show());
    await pass();
    expect(seen.answer).toBe(false);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("answers false when the panel is closed", async () => {
    const seen = watch(panel.show());
    panel.dispose();
    await pass();
    expect(seen.answer).toBe(false);
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe("reviewing all fixes from the panel", () => {
  const FIXABLE = flag(0, 0, 6, {
    fix: {
      kind: "edits",
      title: "Fix",
      edits: [],
      order: 3,
      check: undefined,
    },
  });

  it("names the number of ticks, or has no button", () => {
    const { record, editor } = listed([FIXABLE, SECOND]);
    expect(about(record).at(-1)).toMatchObject({
      review: "Review all fixes (1)",
    });
    source.set(editor.document, [SECOND], STATUS);
    gather();
    expect(about(record).at(-1)).toMatchObject({ review: undefined });
  });

  it("does not work the number out again when only the cursor moves", () => {
    const { editor } = listed([FIXABLE, SECOND]);
    const count = vi.spyOn(source.fixes, "fixCount");
    moveCursor(editor, 1, 6);
    gather();
    moveCursor(editor, 0, 0);
    gather();
    expect(count).not.toHaveBeenCalled();
    source.set(editor.document, [FIXABLE], STATUS);
    gather();
    expect(count).toHaveBeenCalledOnce();
  });

  it("opens the preview for the list on show only", () => {
    const { record, editor } = listed([FIXABLE]);
    const old = lastList(record);
    record.receive({ kind: "review", list: old + 1 });
    expect(source.fixes.review).not.toHaveBeenCalled();
    record.receive({ kind: "review", list: old });
    expect(source.fixes.review).toHaveBeenCalledExactlyOnceWith(
      editor.document,
    );
    // The flags moved, and the panel has not yet shown them.
    source.set(editor.document, [FIXABLE], STATUS);
    record.receive({ kind: "review", list: old });
    expect(source.fixes.review).toHaveBeenCalledOnce();
  });

  it("does nothing for a page that is closed", () => {
    const { record, editor } = listed([FIXABLE]);
    closePage(editor.document);
    record.receive({ kind: "review", list: lastList(record) });
    expect(source.fixes.review).not.toHaveBeenCalled();
  });
});
