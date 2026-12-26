// Dismiss and the word pairs, as the panel passes them on.
import { resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createEvidenceSource } from "./evidence-source.js";
import {
  createFlagPanel,
  type FlagPanel,
  type FlagSource,
} from "./flag-panel.js";
import type { PairPlace } from "./pair-questions.js";
import type { PanelPairs } from "./panel/panel-messages.js";
import { makeFlag } from "./test-support/flags.js";
import {
  changeFolders,
  createWebviewView,
  moveCursor,
  openPage,
  reset,
  shownDocuments,
  showPages,
  state,
  Uri,
  type FakeDocument,
  type FakeFolder,
  type FakeWebviewView,
  type WebviewViewRecord,
} from "./test-support/vscode.js";
import type { PageFlag } from "./worker/messages.js";

// The same list each time, as the validator gives it.
const NO_NOTES: readonly string[] = [];

interface TestPanel extends Pick<FlagPanel, "showPairs" | "dispose"> {
  start(source: unknown): void;
  readonly provider: {
    resolveWebviewView(
      view: FakeWebviewView,
      context: unknown,
      token: unknown,
    ): unknown;
  };
}

const panels: { create(extensionUri: Uri): TestPanel } = {
  create: createFlagPanel,
};

function folder(name: string): FakeFolder {
  return { name, uri: { scheme: "file", fsPath: resolve(name) } };
}

const TEXT = "Please login now.\nThen login again.\n";

function flag(line: number): PageFlag {
  return makeFlag({
    start: { line, character: 7 },
    end: { line, character: 12 },
  });
}

const FLAGS = [flag(0), flag(1)];

let panel: TestPanel;

/** A source that records what the panel asks of it. */
function createSource() {
  const flags = new Map<string, readonly PageFlag[]>();
  const listeners = new Set<() => void>();
  const dismissed: [unknown, PageFlag][] = [];
  const places: (PairPlace | undefined)[] = [];
  const answers: [number, number, string][] = [];
  const dismiss: FlagSource["dismiss"] = (page, chosen) => {
    dismissed.push([page, chosen]);
    return Promise.resolve();
  };
  return {
    dismissed,
    places,
    answers,
    evidence: createEvidenceSource(() => Promise.resolve(undefined)),
    openExample: () => Promise.resolve(),
    chooseTerm: () => Promise.resolve(),
    dismiss,
    fixes: {
      fixCount: () => 0,
      review: () => Promise.resolve(),
      applied: () => undefined,
    },
    pairs: {
      show: (place: PairPlace | undefined) => {
        places.push(place);
      },
      answer: (set: number, pair: number, answer: string) => {
        answers.push([set, pair, answer]);
        return Promise.resolve();
      },
    },
    flags: (page: { uri: { toString(): string } }) =>
      flags.get(page.uri.toString()),
    status: () => undefined,
    notes: () => NO_NOTES,
    onDidChange(listener: () => void) {
      listeners.add(listener);
      return { dispose: () => listeners.delete(listener) };
    },
    set(page: FakeDocument, found: readonly PageFlag[]): void {
      flags.set(page.uri.toString(), found);
      for (const listener of [...listeners]) listener();
    },
  };
}

let source: ReturnType<typeof createSource>;

const pass = () => vi.advanceTimersByTimeAsync(50);

function loaded(record = createWebviewView()): WebviewViewRecord {
  panel.provider.resolveWebviewView(record.view, {}, {});
  record.receive({ kind: "ready" });
  return record;
}

/** A checked page with its two flags listed, the cursor on the first. */
async function listed() {
  state.folders = [folder("docs")];
  const page = openPage(TEXT, "docs/page.md");
  const [editor] = showPages(page);
  if (editor === undefined) throw new Error("No editor.");
  source.set(page, FLAGS);
  panel.start(source);
  const record = loaded();
  moveCursor(editor, 0, 8);
  await pass();
  return { page, editor, record };
}

async function send(record: WebviewViewRecord, message: object) {
  record.receive(message);
  await vi.advanceTimersByTimeAsync(0);
}

/** The newest list's number. */
function listOf(record: WebviewViewRecord): number {
  const found = record.posted
    .flatMap((message) =>
      typeof message === "object" &&
      message !== null &&
      "list" in message &&
      typeof message.list === "number"
        ? [message.list]
        : [],
    )
    .at(-1);
  if (found === undefined) throw new Error("No list was sent.");
  return found;
}

beforeEach(() => {
  reset();
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  panel = panels.create(new Uri("file", resolve("installed/tulis")));
  source = createSource();
});

afterEach(() => {
  panel.dispose();
  vi.useRealTimers();
});

describe("a Dismiss click", () => {
  it("passes on the open flag, and keeps the keyboard in the panel", async () => {
    const { page, record } = await listed();
    await send(record, { kind: "dismiss", list: listOf(record), index: 0 });
    expect(source.dismissed).toEqual([[page, FLAGS[0]]]);
    expect(shownDocuments).toEqual([]);
  });

  it("does nothing for an old list, a closed flag or a changed page", async () => {
    const { page, record } = await listed();
    const list = listOf(record);
    await send(record, { kind: "dismiss", list: list - 1, index: 0 });
    await send(record, { kind: "dismiss", list, index: 1 });
    await send(record, { kind: "dismiss", list, index: 9 });
    source.set(page, [flag(0)]);
    await send(record, { kind: "dismiss", list, index: 0 });
    expect(source.dismissed).toEqual([]);
  });
});

describe("the word pairs", () => {
  const PAIRS: PanelPairs = {
    set: 1,
    question: { heading: "Q", pair: undefined },
    heading: "H",
    answers: { yes: "Yes", no: "No", later: "Not now" },
    pairs: [],
  };

  it("does nothing before there is a source", async () => {
    const record = loaded();
    await send(record, { kind: "dismiss", list: 1, index: 0 });
    await send(record, { kind: "answer", set: 1, pair: 0, answer: "yes" });
    expect(source.dismissed).toEqual([]);
    expect(source.answers).toEqual([]);
    expect(source.places).toEqual([]);
  });

  it("passes answers on and posts the pairs", async () => {
    const { record } = await listed();
    await send(record, { kind: "answer", set: 4, pair: 2, answer: "later" });
    expect(source.answers).toEqual([[4, 2, "later"]]);
    panel.showPairs(PAIRS);
    expect(record.posted.at(-1)).toEqual({ kind: "pairs", pairs: PAIRS });
  });

  it("says where the panel is, and nothing while it is hidden", async () => {
    const { page, record } = await listed();
    const here = { folder: resolve("docs"), page };
    expect(source.places.at(-1)).toEqual(here);

    record.setVisible(false);
    expect(source.places.at(-1)).toBeUndefined();
    source.places.length = 0;
    source.set(page, [flag(0)]);
    await pass();
    expect(source.places).toEqual([]);

    record.setVisible(true);
    await send(record, { kind: "ready" });
    // The page starts empty, so what was sent before is forgotten first.
    expect(source.places).toEqual([undefined, here]);

    record.dispose();
    expect(source.places.at(-1)).toBeUndefined();
  });

  it("leaves the panel once when no one folder is meant", async () => {
    const { page, record } = await listed();
    changeFolders({ added: [folder("site")] });
    const pair = { words: "a, b", about: "", example: [] };
    const question = { heading: "Q", pair: 0 };
    panel.showPairs({ ...PAIRS, question, pairs: [pair] });
    record.posted.length = 0;
    showPages(openPage("x", "docs/code.ts"));
    await pass();
    showPages(openPage("x", "site/code.ts"));
    await pass();
    const isPairs = (message: unknown) =>
      typeof message === "object" &&
      message !== null &&
      "kind" in message &&
      message.kind === "pairs";
    expect(record.posted.filter(isPairs)).toEqual([
      { kind: "pairs", pairs: PAIRS },
    ]);

    // A new page of the panel shows none, so nothing is taken away from it.
    showPages(page);
    await pass();
    panel.showPairs({ ...PAIRS, question, pairs: [pair] });
    record.setVisible(false);
    record.posted.length = 0;
    showPages(openPage("x", "docs/code.ts"));
    record.setVisible(true);
    await send(record, { kind: "ready" });
    await pass();
    expect(record.posted.filter(isPairs)).toEqual([]);
  });

  it("is about the active page's folder, or else the only one", async () => {
    state.folders = [folder("docs"), folder("site")];
    const unchecked = openPage(TEXT, "site/page.md");
    showPages(unchecked);
    panel.start(source);
    loaded();
    await pass();
    expect(source.places.at(-1)).toEqual({
      folder: resolve("site"),
      page: undefined,
    });

    // With two folders and no page of either, there is none to choose.
    for (const name of ["elsewhere/note.md", "docs/code.ts"]) {
      source.places.length = 0;
      showPages(openPage("x", name));
      await pass();
      expect(source.places).toEqual([undefined]);
    }

    changeFolders({ removed: state.folders.slice(1) });
    await pass();
    expect(source.places.at(-1)).toEqual({
      folder: resolve("docs"),
      page: undefined,
    });

    showPages(openPage("x", "docs/code.ts"));
    await pass();
    expect(source.places.at(-1)).toEqual({
      folder: resolve("docs"),
      page: undefined,
    });

    // A folder that is not on this computer is none to choose.
    const remote = { scheme: "vscode-vfs", fsPath: resolve("remote") };
    source.places.length = 0;
    changeFolders({ added: [{ name: "remote", uri: remote }] });
    await pass();
    expect(source.places).toEqual([
      { folder: resolve("docs"), page: undefined },
    ]);
  });
});
