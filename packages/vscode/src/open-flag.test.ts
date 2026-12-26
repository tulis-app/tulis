// The evidence of the open flag, driven through the panel.
import { resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createEvidenceSource, type FindEvidence } from "./evidence-source.js";
import { createFlagPanel, type FlagPanel } from "./flag-panel.js";
import {
  MAX_COUNT_ROWS,
  MAX_EXAMPLE_LINES,
  MAX_PANEL_FLAGS,
  parseToPanel,
  type PanelEvidence,
} from "./panel/panel-messages.js";
import { DISMISS_BUTTON } from "./team-text.js";
import { makeFlag } from "./test-support/flags.js";
import {
  appliedEdits,
  closePage,
  createWebviewView,
  editPage,
  executed,
  focusEditor,
  informationMessages,
  moveCursor,
  openPage,
  Range,
  reset,
  shownDocuments,
  showPages,
  state,
  Uri,
  window,
  workspace,
  type Disposable,
  type FakeDocument,
  type FakeWebviewView,
  type WebviewViewRecord,
} from "./test-support/vscode.js";
import {
  APPLY_FIX,
  COUNTS_HEADING,
  EXAMPLES_FAILED,
  EXAMPLES_HEADING,
  FINDING_EXAMPLES,
  NO_EXAMPLES,
} from "./validate-text.js";
import {
  MAX_COUNTS,
  MAX_EXAMPLES,
  type EvidenceExample,
  type EvidenceSubject,
  type PageFlag,
} from "./worker/messages.js";

// The same list each time, as the validator gives it.
const NO_NOTES: readonly string[] = [];

interface TestPanel extends Pick<
  FlagPanel,
  "start" | "show" | "showEvidence" | "dispose"
> {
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

type Outcome = Awaited<ReturnType<FindEvidence>>;

interface Search {
  readonly query: Parameters<FindEvidence>[0];
  answer(outcome: Outcome): void;
}

const TEXT = "Please login now.\nThen login again.\n";
const DOCS = { name: "docs", uri: { scheme: "file", fsPath: resolve("docs") } };

/** A flag on "login" on this line, which can be fixed. */
function flag(line: number, parts: Partial<PageFlag> = {}): PageFlag {
  const from = line === 0 ? 7 : 5;
  const start = { line, character: from };
  const end = { line, character: from + 5 };
  const edit = { start, end, before: "login", after: "log in" };
  return makeFlag({
    start,
    end,
    fix: {
      kind: "edits",
      title: "Fix",
      edits: [edit],
      order: 3,
      check: undefined,
    },
    ...parts,
  });
}

function example(number: number): EvidenceExample {
  return {
    file: `docs/guide-${String(number)}.md`,
    blob: "a".repeat(40),
    line: 12,
    name: `guide-${String(number)}.md`,
    folder: "docs",
    text: "Please log in.",
  };
}

const found = (...numbers: number[]): Outcome => ({
  kind: "found",
  examples: numbers.map(example),
});

/** What the panel shows for flag() with these examples. */
function shown(
  note: string | undefined,
  lines: readonly number[] = [],
  button: "button" | "no button" = "button",
): PanelEvidence {
  return {
    apply: button === "button" ? APPLY_FIX : undefined,
    dismiss: DISMISS_BUTTON,
    choose: undefined,
    counts: {
      heading: COUNTS_HEADING,
      rows: [
        { label: '"log in"', text: "5 docs" },
        { label: '"login"', text: "0 docs" },
      ],
    },
    examples: {
      heading: EXAMPLES_HEADING,
      note,
      lines: lines.map((number) => ({
        place: `guide-${String(number)}.md:13`,
        folder: "docs",
        text: "Please log in.",
      })),
    },
  };
}

let panel: TestPanel;

const pass = (ms = 50) => vi.advanceTimersByTimeAsync(ms);
/** Long enough for a change to be shown and its examples asked for. */
const wait = () => pass(250);

function resolveView(record = createWebviewView()): WebviewViewRecord {
  panel.provider.resolveWebviewView(record.view, {}, {});
  return record;
}

function setUp(flags: readonly PageFlag[], { view = true } = {}) {
  state.folders = [DOCS];
  const page = openPage(TEXT, "docs/page.md");
  const [editor] = showPages(page);
  if (editor === undefined) throw new Error("No editor.");
  const searches: Search[] = [];
  const openExample = vi.fn(() => Promise.resolve());
  const listeners = new Set<() => void>();
  const evidenceListeners = new Set<() => void>();
  const evidence = createEvidenceSource(
    (query) =>
      new Promise((answer) => {
        searches.push({ query, answer });
      }),
  );
  let current = flags;
  panel.start({
    flags: () => current,
    status: () => undefined,
    notes: () => NO_NOTES,
    onDidChange(listener: () => void): Disposable {
      listeners.add(listener);
      return { dispose: () => listeners.delete(listener) };
    },
    evidence: {
      examples: (query) => evidence.examples(query),
      onDidChange(listener) {
        const subscription = evidence.onDidChange(listener);
        evidenceListeners.add(listener);
        return {
          dispose() {
            subscription.dispose();
            evidenceListeners.delete(listener);
          },
        };
      },
    },
    openExample,
    dismiss: () => Promise.resolve(),
    chooseTerm: () => Promise.resolve(),
    fixes: {
      fixCount: () => 0,
      review: () => Promise.resolve(),
      applied: () => undefined,
    },
    pairs: { show: () => undefined, answer: () => Promise.resolve() },
  });
  const record = view ? resolveView() : createWebviewView();
  if (view) record.receive({ kind: "ready" });
  const change = (next: readonly PageFlag[]) => {
    current = next;
    for (const listener of listeners) listener();
  };
  return {
    page,
    editor,
    searches,
    openExample,
    record,
    change,
    evidenceListeners,
  };
}

/** The evidence messages, each checked as the panel's page checks them. */
function sent(record: WebviewViewRecord) {
  return record.posted.flatMap((message) => {
    const parsed = parseToPanel(message);
    if (parsed === undefined) throw new Error("The page would refuse this.");
    return parsed.kind === "evidence" ? [parsed] : [];
  });
}

const latest = (record: WebviewViewRecord) => sent(record).at(-1)?.evidence;

function lastList(record: WebviewViewRecord): number {
  const list = sent(record).at(-1)?.list;
  if (list === undefined) throw new Error("No list.");
  return list;
}

async function click(
  record: WebviewViewRecord,
  kind: "go" | "apply" | "open",
  index: number,
  { list = lastList(record), example = 0 } = {},
): Promise<void> {
  record.receive({ kind, list, index, example });
  await pass(0);
}

/** A promise's answer so far. */
function watch<T>(promise: Promise<T>) {
  const seen: { done: boolean; value: T | undefined } = {
    done: false,
    value: undefined,
  };
  void promise.then((value) => {
    seen.done = true;
    seen.value = value;
  });
  return seen;
}

beforeEach(() => {
  reset();
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  panel = panels.create(new Uri("file", resolve("installed/tulis")));
});

afterEach(() => {
  panel.dispose();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("the evidence of the open flag", () => {
  it("shows the counts and the button at once, then the examples", async () => {
    const { editor, record, searches, page } = setUp([flag(0)]);
    expect(sent(record)).toEqual([]);
    moveCursor(editor, 0, 8);
    await pass();
    expect(sent(record)).toEqual([
      {
        kind: "evidence",
        list: 1,
        index: 0,
        evidence: shown(FINDING_EXAMPLES),
      },
    ]);
    await pass(149);
    expect(searches).toEqual([]);
    await pass(1);
    expect(searches.map(({ query }) => query)).toEqual([
      {
        folder: DOCS.uri.fsPath,
        file: page.uri.fsPath,
        subject: flag(0).evidence?.subject,
      },
    ]);
    searches[0]?.answer(found(1, 2));
    await pass(0);
    expect(latest(record)).toEqual(shown(undefined, [1, 2]));
    expect(sent(record)).toHaveLength(2);
  });

  it.each<[string, Outcome, string]>([
    ["none are found", found(), NO_EXAMPLES],
    ["the worker is stopped", { kind: "stopped" }, EXAMPLES_FAILED],
    [
      "the search fails",
      { kind: "failed", problem: "other", errorName: undefined },
      EXAMPLES_FAILED,
    ],
  ])("says so when %s", async (_name, outcome, note) => {
    const { editor, record, searches } = setUp([flag(0)]);
    moveCursor(editor, 0, 8);
    await wait();
    searches[0]?.answer(outcome);
    await pass(0);
    expect(latest(record)).toEqual(shown(note));
  });

  it("has no Dismiss button for a term the team chose", async () => {
    const { editor, record } = setUp([flag(0, { dismiss: undefined })]);
    moveCursor(editor, 0, 8);
    await pass();
    expect(latest(record)?.apply).toBe(APPLY_FIX);
    expect(latest(record)?.dismiss).toBeUndefined();
  });

  it("has no counts and no search for a flag without evidence", async () => {
    const { editor, record, searches } = setUp([
      flag(0, { evidence: undefined }),
    ]);
    moveCursor(editor, 0, 8);
    await wait();
    expect(latest(record)?.counts.rows).toEqual([]);
    expect(latest(record)?.examples.note).toBe(NO_EXAMPLES);
    expect(searches).toEqual([]);
  });

  it("is sent again only when the list is, and keeps its answer", async () => {
    const first = flag(0);
    const flags = [first];
    const { editor, record, searches, change } = setUp(flags);
    moveCursor(editor, 0, 8);
    await wait();
    searches[0]?.answer(found(1));
    await pass(0);
    change(flags);
    await wait();
    expect(sent(record)).toHaveLength(2);
    // Typing elsewhere moves the flag and keeps its evidence.
    change([{ ...first }]);
    await wait();
    expect(sent(record)).toHaveLength(3);
    expect(latest(record)).toEqual(shown(undefined, [1]));
    expect(searches).toHaveLength(1);
  });

  it("shows the last examples while a new check is asked", async () => {
    const { editor, record, searches, change, openExample } = setUp([flag(0)]);
    moveCursor(editor, 0, 8);
    await wait();
    searches[0]?.answer(found(1));
    await pass(0);
    change([flag(0, { fix: { kind: "none" } })]);
    await pass();
    expect(latest(record)).toEqual(shown(undefined, [1], "no button"));
    await click(record, "open", 0);
    expect(openExample).toHaveBeenCalledWith(DOCS.uri.fsPath, example(1));
    await wait();
    expect(searches).toHaveLength(2);
    const before = sent(record).length;
    searches[1]?.answer(found(1));
    await pass(0);
    expect(sent(record)).toHaveLength(before);
    change([flag(0)]);
    await wait();
    searches[2]?.answer(found(2));
    await pass(0);
    expect(latest(record)).toEqual(shown(undefined, [2]));
    const notes = sent(record)
      .slice(2)
      .map(({ evidence }) => evidence.examples.note);
    expect(notes).not.toContain(FINDING_EXAMPLES);
  });

  it("asks at most twice while the cursor passes over ten flags", async () => {
    const flags = Array.from({ length: 10 }, (_, index) =>
      makeFlag({
        start: { line: 0, character: index },
        end: { line: 0, character: index },
        evidence: {
          subject: { kind: "template", hash: String(index) },
          counts: [],
        },
      }),
    );
    const { editor, searches } = setUp(flags);
    for (let character = 0; character < 10; character += 1) {
      moveCursor(editor, 0, character);
      await pass(100);
    }
    await wait();
    expect(searches.length).toBeLessThanOrEqual(2);
    // The last one is asked for once the search before it has answered.
    searches[0]?.answer(found());
    await wait();
    expect(searches.at(-1)?.query.subject).toEqual({
      kind: "template",
      hash: "9",
    });
    expect(searches.length).toBeLessThanOrEqual(2);
  });

  it("waits again from the start when another flag opens", async () => {
    const other = flag(1, {
      evidence: { subject: { kind: "template", hash: "b" }, counts: [] },
    });
    const { editor, searches } = setUp([flag(0), other]);
    moveCursor(editor, 0, 8);
    await pass(100);
    moveCursor(editor, 1, 6);
    await pass(150);
    expect(searches).toEqual([]);
    await pass(100);
    expect(searches.map(({ query }) => query.subject)).toEqual([
      other.evidence?.subject,
    ]);
  });

  it("looks only for the open flag once a search has answered", async () => {
    const other = flag(1, {
      evidence: { subject: { kind: "template", hash: "b" }, counts: [] },
    });
    const { editor, searches } = setUp([flag(0), other]);
    moveCursor(editor, 0, 8);
    await wait();
    moveCursor(editor, 1, 6);
    await wait();
    moveCursor(editor, 0, 0);
    await pass();
    searches[0]?.answer(found());
    await wait();
    expect(searches).toHaveLength(1);
  });

  it("asks for nothing once the panel is off screen", async () => {
    const other = flag(1);
    const { editor, record, searches } = setUp([flag(0), other]);
    moveCursor(editor, 0, 8);
    await pass();
    record.setVisible(false);
    await wait();
    expect(searches).toEqual([]);
    record.setVisible(true);
    record.receive({ kind: "ready" });
    await pass();
    record.dispose();
    await wait();
    expect(searches).toEqual([]);
  });

  it("fails without a search for a page outside the open folders", async () => {
    const { editor, record, searches } = setUp([flag(0)]);
    state.folders = [];
    moveCursor(editor, 0, 8);
    await wait();
    expect(latest(record)).toEqual(shown(EXAMPLES_FAILED));
    expect(searches).toEqual([]);
  });

  it("does not ask again on each key press after a failed search", async () => {
    const first = flag(0);
    const { editor, record, searches, change } = setUp([first]);
    moveCursor(editor, 0, 8);
    await wait();
    searches[0]?.answer({ kind: "stopped" });
    await pass(0);
    for (let press = 0; press < 10; press += 1) {
      change([{ ...first }]);
      await wait();
    }
    expect(searches).toHaveLength(1);
    expect(latest(record)).toEqual(shown(EXAMPLES_FAILED));
    expect(vi.getTimerCount()).toBe(0);
  });

  it("is sent again when the cursor comes back to the flag", async () => {
    const { editor, record, searches } = setUp([flag(0)]);
    moveCursor(editor, 0, 8);
    await wait();
    searches[0]?.answer(found(1));
    await pass(0);
    moveCursor(editor, 0, 0);
    await wait();
    const before = sent(record).length;
    moveCursor(editor, 0, 8);
    await wait();
    expect(sent(record)).toHaveLength(before + 1);
    expect(latest(record)).toEqual(shown(undefined, [1]));
    expect(searches).toHaveLength(1);
  });

  it("opens the doc as the newest search found it", async () => {
    const { editor, record, searches, change, openExample } = setUp([flag(0)]);
    moveCursor(editor, 0, 8);
    await wait();
    searches[0]?.answer(found(1));
    await pass(0);
    change([flag(0)]);
    await wait();
    // It reads the same, but the doc has changed on the main branch.
    const newer = { ...example(1), blob: "b".repeat(40) };
    searches[1]?.answer({ kind: "found", examples: [newer] });
    await pass(0);
    await click(record, "open", 0);
    expect(openExample).toHaveBeenCalledExactlyOnceWith(DOCS.uri.fsPath, newer);
  });

  it("leaves nothing running once Tulis is closed", async () => {
    const { editor, record, searches, evidenceListeners } = setUp([flag(0)]);
    moveCursor(editor, 0, 8);
    await wait();
    expect(evidenceListeners.size).toBe(1);
    panel.dispose();
    expect(evidenceListeners.size).toBe(0);
    expect(vi.getTimerCount()).toBe(0);
    const before = record.posted.length;
    searches[0]?.answer(found(1));
    await wait();
    expect(record.posted).toHaveLength(before);
  });

  it("keeps every message within what the page takes", async () => {
    const long = "x".repeat(1_000);
    const { editor, record, searches } = setUp([flag(0)]);
    moveCursor(editor, 0, 8);
    await wait();
    searches[0]?.answer({
      kind: "found",
      examples: Array.from({ length: 7 }, () => ({
        ...example(1),
        name: long,
        folder: `${long}x`,
        text: `${long}x`,
        line: 999_999,
      })),
    });
    await pass(0);
    const lines = latest(record)?.examples.lines ?? [];
    expect(lines).toHaveLength(MAX_EXAMPLE_LINES);
    expect(lines[0]?.place).toHaveLength(1_000);
    expect(lines[0]?.place.endsWith(":1000000")).toBe(true);
  });

  it("has room for all the counts and examples the worker sends", () => {
    expect(MAX_COUNT_ROWS).toBe(MAX_COUNTS);
    expect(MAX_EXAMPLE_LINES).toBe(MAX_EXAMPLES);
  });
});

describe("the examples of one flag", () => {
  const value = {
    kind: "value",
    dimension: "term.log-in.verb",
    value: "log in",
    docType: "docs",
  } as const;
  const template = { kind: "template", hash: "a" } as const;
  const about = (subject: EvidenceSubject) =>
    flag(0, { evidence: { subject, counts: [] } });

  it.each<[string, EvidenceSubject, EvidenceSubject]>([
    ["another check", value, { ...value, dimension: "term.log-in.noun" }],
    ["another house style", value, { ...value, value: "sign in" }],
    ["another type of doc", value, { ...value, docType: "blog" }],
    ["another sentence pattern", template, { ...template, hash: "b" }],
    ["a sentence pattern", value, template],
    ["a word choice", template, value],
  ])("are not shown for %s", async (_name, first, second) => {
    const { editor, record, searches, change, openExample } = setUp([
      about(first),
    ]);
    moveCursor(editor, 0, 8);
    await wait();
    searches[0]?.answer(found(1));
    await pass(0);
    change([about(second)]);
    await pass();
    expect(latest(record)?.examples).toMatchObject({
      note: FINDING_EXAMPLES,
      lines: [],
    });
    await click(record, "open", 0);
    expect(openExample).not.toHaveBeenCalled();
  });

  it("are not shown for another page, which can be of another repo", async () => {
    const { editor, record, searches, change } = setUp([about(value)]);
    moveCursor(editor, 0, 8);
    await wait();
    searches[0]?.answer(found(1));
    await pass(0);
    change([about({ ...value })]);
    const [other] = showPages(openPage(TEXT, "docs/other.md"));
    if (other === undefined) throw new Error("No editor.");
    moveCursor(other, 0, 8);
    await pass();
    expect(latest(record)?.examples).toMatchObject({
      note: FINDING_EXAMPLES,
      lines: [],
    });
  });
});

describe("flags that overlap", () => {
  const whole = makeFlag({
    end: { line: 0, character: 17 },
    evidence: undefined,
  });

  it("keep open the one the writer chose", async () => {
    const inner = flag(0);
    const { editor, record } = setUp([whole, inner]);
    moveCursor(editor, 0, 8);
    await pass();
    expect(sent(record).at(-1)?.index).toBe(0);
    await click(record, "go", 1);
    await wait();
    expect(sent(record).at(-1)?.index).toBe(1);
    moveCursor(editor, 0, 9);
    await wait();
    expect(sent(record).at(-1)?.index).toBe(1);
    // Off it, the first flag at the cursor is open again.
    moveCursor(editor, 0, 2);
    await wait();
    expect(sent(record).at(-1)?.index).toBe(0);
  });

  it("open the chosen one even when the cursor is there already", async () => {
    const same = makeFlag({ end: { line: 0, character: 4 } });
    const { record } = setUp([whole, same]);
    await pass();
    await click(record, "go", 1);
    await wait();
    expect(sent(record).at(-1)?.index).toBe(1);
  });
});

describe("choosing in the panel", () => {
  it("opens the chosen flag although VS Code reports no change", async () => {
    const same = makeFlag({ end: { line: 0, character: 4 } });
    const whole = makeFlag({ end: { line: 0, character: 17 } });
    const { editor, record } = setUp([whole, same]);
    await pass();
    // A page that is active already, with its cursor in place already.
    vi.spyOn(window, "showTextDocument").mockResolvedValue(editor);
    await click(record, "go", 1);
    await wait();
    expect(sent(record).at(-1)?.index).toBe(1);
  });
});

describe("Apply", () => {
  async function open(flags = [flag(0)]) {
    const all = setUp(flags);
    moveCursor(all.editor, 0, 8);
    await wait();
    return all;
  }

  it("changes the page once, checks it again and gives it focus", async () => {
    const { page, record } = await open();
    focusEditor(undefined);
    record.receive({ kind: "apply", list: lastList(record), index: 0 });
    record.receive({ kind: "apply", list: lastList(record), index: 0 });
    await pass(0);
    expect(page.getText()).toBe("Please log in now.\nThen login again.\n");
    expect(appliedEdits).toHaveLength(1);
    expect(executed).toEqual([
      { id: "tulis.recheckAfterFix", args: [page.uri.toString()] },
    ]);
    expect(shownDocuments).toEqual([{ document: page, column: 1 }]);
    expect(window.activeTextEditor?.document).toBe(page);
  });

  it("does not send a second edit while the first is on its way", async () => {
    const { record } = await open();
    let finish: (made: boolean) => void = () => undefined;
    const edit = vi.spyOn(workspace, "applyEdit").mockReturnValue(
      new Promise<boolean>((done) => {
        finish = done;
      }),
    );
    await click(record, "apply", 0);
    await click(record, "apply", 0);
    expect(edit).toHaveBeenCalledOnce();
    finish(false);
    await pass(0);
    await click(record, "apply", 0);
    expect(edit).toHaveBeenCalledTimes(2);
  });

  it("only refreshes when the fix can't go in", async () => {
    const { page, record } = await open();
    state.refusesEdits = true;
    await click(record, "apply", 0);
    expect(page.getText()).toBe(TEXT);
    expect(executed).toEqual([]);
    expect(shownDocuments).toEqual([]);
  });

  it("takes the button away when the page no longer holds the words", async () => {
    const { page, record } = await open();
    // The flags stay as they were, so only the page's text can tell.
    editPage(page, [{ range: new Range(0, 7, 0, 12), text: "enter" }]);
    await click(record, "apply", 0);
    await wait();
    expect(appliedEdits).toEqual([]);
    expect(latest(record)).toEqual(shown(FINDING_EXAMPLES, [], "no button"));
  });

  it("is not offered for a flag that lost its fix", async () => {
    const { record } = await open([flag(0, { fix: { kind: "outdated" } })]);
    expect(latest(record)?.apply).toBeUndefined();
    await click(record, "apply", 0);
    expect(appliedEdits).toEqual([]);
  });

  it("does nothing for an old list, another flag or a closed page", async () => {
    const { page, record, change } = await open([flag(0), flag(1)]);
    const old = lastList(record);
    await click(record, "apply", 1);
    await click(record, "apply", 7);
    await click(record, "apply", 0, { list: old + 1 });
    change([flag(0), flag(1)]);
    await click(record, "apply", 0, { list: old });
    await wait();
    closePage(page);
    await click(record, "apply", 0);
    expect(appliedEdits).toEqual([]);
    expect(executed).toEqual([]);
  });
});

describe("an example", () => {
  async function open() {
    const all = setUp([flag(0), flag(1)]);
    moveCursor(all.editor, 0, 8);
    await wait();
    all.searches[0]?.answer(found(1, 2));
    await pass(0);
    return all;
  }

  it("is opened for the page's folder", async () => {
    const { record, openExample } = await open();
    await click(record, "open", 0, { example: 1 });
    expect(openExample).toHaveBeenCalledExactlyOnceWith(
      DOCS.uri.fsPath,
      example(2),
    );
  });

  it("is not opened for a wrong list, flag or number", async () => {
    const { record, openExample, change } = await open();
    const old = lastList(record);
    await click(record, "open", 0, { example: 2 });
    await click(record, "open", 0, { example: -1 });
    await click(record, "open", 1);
    await click(record, "open", 0, { list: old + 1 });
    change([flag(0), flag(1)]);
    await click(record, "open", 0, { list: old });
    expect(openExample).not.toHaveBeenCalled();
  });
});

describe("the link in a hover", () => {
  const address = (page: FakeDocument) => page.uri.toString();

  it("goes to the flag, opens the panel and answers with the examples", async () => {
    const { page, editor, searches, record } = setUp([flag(0), flag(1)]);
    const reveals = () => editor.reveals.length;
    const seen = watch(panel.showEvidence([address(page), 1]));
    await wait();
    expect(editor.selection.active).toEqual({ line: 1, character: 5 });
    expect(reveals()).toBe(1);
    // No hover is opened again.
    expect(executed).toEqual([{ id: "tulis.flags.focus", args: [] }]);
    expect(seen.done).toBe(false);
    searches[0]?.answer(found(1));
    await pass(0);
    expect(seen.value).toEqual(shown(undefined, [1]));
    expect(sent(record).at(-1)?.index).toBe(1);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("leaves the cursor that is on the flag, and chooses that flag", async () => {
    const whole = makeFlag({ end: { line: 0, character: 17 } });
    const { page, editor, searches, record } = setUp([whole, flag(0)]);
    moveCursor(editor, 0, 9);
    await pass();
    const seen = watch(panel.showEvidence([address(page), 1]));
    await wait();
    searches[0]?.answer(found());
    await wait();
    searches[1]?.answer(found(2));
    await pass(0);
    expect(editor.selection.active).toEqual({ line: 0, character: 9 });
    expect(sent(record).at(-1)?.index).toBe(1);
    expect(seen.done).toBe(true);
  });

  it("waits for a panel that is not there yet", async () => {
    const { page, searches, record } = setUp([flag(0)], { view: false });
    const seen = watch(panel.showEvidence([address(page), 0]));
    await pass();
    resolveView(record).receive({ kind: "ready" });
    await wait();
    searches[0]?.answer(found(1));
    await pass(0);
    expect(seen.value).toEqual(shown(undefined, [1]));
  });

  it("answers undefined when the panel can't be shown", async () => {
    const { page } = setUp([flag(0)], { view: false });
    const seen = watch(panel.showEvidence([address(page), 0]));
    await pass(5_000);
    expect(seen).toEqual({ done: true, value: undefined });
  });

  it("answers at once when the cursor left before the panel opened", async () => {
    const { page, editor, record } = setUp([flag(0)], { view: false });
    const seen = watch(panel.showEvidence([address(page), 0]));
    await pass();
    moveCursor(editor, 1, 0);
    resolveView(record).receive({ kind: "ready" });
    await pass();
    expect(seen).toEqual({ done: true, value: undefined });
  });

  it("leaves the cursor when the flags change while the page is shown", async () => {
    const { page, editor, change } = setUp([flag(1)]);
    let finish: (shown: typeof editor) => void = () => undefined;
    vi.spyOn(window, "showTextDocument").mockReturnValue(
      new Promise((done) => {
        finish = done;
      }),
    );
    const seen = watch(panel.showEvidence([address(page), 0]));
    change([flag(0)]);
    finish(editor);
    await pass(0);
    expect(seen).toEqual({ done: true, value: undefined });
    expect(editor.selection.active).toEqual({ line: 0, character: 0 });
    expect(executed).toEqual([]);
  });

  it("answers at once for a flag past the most that are listed", async () => {
    const { page, editor } = setUp([
      ...Array.from({ length: MAX_PANEL_FLAGS }, () => flag(0)),
      flag(1),
    ]);
    const seen = watch(panel.showEvidence([address(page), MAX_PANEL_FLAGS]));
    await pass(0);
    expect(seen).toEqual({ done: true, value: undefined });
    expect(editor.selection.active).toEqual({ line: 1, character: 5 });
  });

  it("answers undefined after 20 s", async () => {
    const { page } = setUp([flag(0)]);
    const seen = watch(panel.showEvidence([address(page), 0]));
    await pass(19_999);
    expect(seen.done).toBe(false);
    await pass(1);
    expect(seen).toEqual({ done: true, value: undefined });
  });

  it.each<[string, (all: ReturnType<typeof setUp>) => void]>([
    [
      "the cursor leaves",
      ({ editor }) => {
        moveCursor(editor, 0, 0);
      },
    ],
    [
      "the flag goes",
      ({ change }) => {
        change([]);
      },
    ],
    [
      "the panel is hidden",
      ({ record }) => {
        record.setVisible(false);
      },
    ],
    [
      "Tulis is closed",
      () => {
        panel.dispose();
      },
    ],
  ])("answers undefined when %s", async (_name, happen) => {
    const all = setUp([flag(0)]);
    const seen = watch(panel.showEvidence([address(all.page), 0]));
    await wait();
    happen(all);
    await wait();
    expect(seen).toEqual({ done: true, value: undefined });
  });

  it("does nothing before Tulis is started", async () => {
    const page = openPage(TEXT, "docs/page.md");
    showPages(page);
    await expect(
      panel.showEvidence([page.uri.toString(), 0]),
    ).resolves.toBeUndefined();
    expect(executed).toEqual([]);
    expect(shownDocuments).toEqual([]);
  });

  it("does nothing with arguments that are not an address and a place", async () => {
    const { page, searches, editor } = setUp([flag(1)]);
    const good = address(page);
    const trap = {
      get length(): number {
        throw new Error("Read.");
      },
      toString: () => good,
    };
    const odd: unknown[] = [
      undefined,
      7,
      good,
      trap,
      [],
      [good],
      [good, 0, 0],
      [[good, 0]],
      [trap, 0],
      [page.uri, 0],
      [`${good}x`, 0],
      [good, "0"],
      [good, -1],
      [good, 0.5],
      [good, Number.NaN],
      [good, 1],
      [good, 2 ** 60],
      [good, "length"],
      [good, "__proto__"],
    ];
    for (const argument of odd) {
      await expect(panel.showEvidence(argument)).resolves.toBeUndefined();
    }
    await wait();
    expect(shownDocuments).toEqual([]);
    expect(executed).toEqual([]);
    expect(searches).toEqual([]);
    expect(editor.selection.active).toEqual({ line: 0, character: 0 });
  });

  it("answers undefined, without the error, when the page can't be shown", async () => {
    const { page } = setUp([flag(0)]);
    vi.spyOn(window, "showTextDocument").mockRejectedValue(new Error(TEXT));
    await expect(
      panel.showEvidence([address(page), 0]),
    ).resolves.toBeUndefined();
    expect(informationMessages).toEqual([]);
    expect(workspace.textDocuments).toContain(page);
  });
});
