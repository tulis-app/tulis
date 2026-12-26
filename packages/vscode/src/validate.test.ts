import { EventEmitter } from "node:events";
import { resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
// The real type, which the stand-in stands for while the tests run.
import { Uri as RealUri } from "vscode";
import type {
  EngineWorker,
  HostCheckOutcome,
  PageToCheck,
} from "./engine-host.js";
import { activate } from "./extension.js";
import { createHighlights } from "./highlights.js";
import { makeFlag } from "./test-support/flags.js";
import {
  createMemento,
  channels,
  changeFolders,
  changeLineEndings,
  closePage,
  decorationTypes,
  editPage,
  errorMessages,
  focusEditor,
  folderReads,
  grantTrust,
  informationMessages,
  lookups,
  offsetAt,
  openPage,
  pageListenerCount,
  placeAt,
  registered,
  reset,
  showPages,
  state,
  statusBarItems,
  createWebviewView,
  webviewProviders,
  Uri,
  window,
  type Disposable,
  type FakeDocument,
  type FakeEditor,
  type FakeFolder,
} from "./test-support/vscode.js";
import { createValidator, type Checked, type Validator } from "./validate.js";
import {
  parseRequest,
  type CheckOutcome,
  type CheckRequest,
  type IndexRequest,
  type NotCheckedReason,
  type PageFlag,
} from "./worker/messages.js";

/** Learns folders at once unless held, and keeps checks for the test. */
class FakeWorker extends EventEmitter {
  readonly checks: CheckRequest[] = [];
  readonly held: IndexRequest[] = [];
  /** Folders whose learning waits for `learn`. */
  readonly slow = new Set<string>();

  postMessage(message: unknown): void {
    const request = parseRequest(message);
    if (request === undefined) throw new Error("Not a request.");
    if (request.kind === "check") {
      this.checks.push(request);
    } else if (request.kind === "pairs") {
      // The panel asks for these; no test here needs them.
    } else if (request.kind !== "index") {
      throw new Error("Not an index or check request.");
    } else if (this.slow.has(request.folder)) {
      this.held.push(request);
    } else {
      setImmediate(() => {
        this.indexed(request.id);
      });
    }
  }

  private indexed(id: number): void {
    const outcome = {
      kind: "indexed",
      docs: 3,
      conventions: 0,
      ms: 500,
      tooFewDocs: undefined,
      shallow: false,
    };
    this.emit("message", { kind: "index-reply", id, outcome });
  }

  /** Says how far the learning of every held folder has got. */
  step(done: number, total: number): void {
    for (const { id } of this.held) {
      this.emit("message", { kind: "index-progress", id, done, total });
    }
  }

  /** Finishes learning every held folder. */
  learn(): void {
    for (const { id } of this.held.splice(0)) this.indexed(id);
  }

  terminate(): Promise<number> {
    return Promise.resolve(0);
  }
}

/** Lets everything that is already waiting run. */
async function settle(): Promise<void> {
  for (let turn = 0; turn < 3; turn += 1) {
    await new Promise((done) => setImmediate(done));
  }
}

function folder(name: string, scheme = "file"): FakeFolder {
  return { name, uri: { scheme, fsPath: resolve(name) } };
}

interface Started {
  readonly workers: FakeWorker[];
  readonly subscriptions: Disposable[];
  readonly dispose: () => void;
}

let slow: string[];

function start(): Started {
  const workers: FakeWorker[] = [];
  const subscriptions: Disposable[] = [];
  activate(
    {
      subscriptions,
      extension: { packageJSON: {} },
      extensionUri: RealUri.file(resolve("installed/tulis")),
      workspaceState: createMemento(),
    },
    (): EngineWorker => {
      const worker = new FakeWorker();
      for (const name of slow) worker.slow.add(resolve(name));
      workers.push(worker);
      return worker;
    },
  );
  return {
    workers,
    subscriptions,
    dispose: () => {
      for (const subscription of subscriptions) subscription.dispose();
    },
  };
}

/** Starts, shows one page and lets the folders be learned. */
async function ready(
  page = guide(),
): Promise<Started & { page: FakeDocument }> {
  showPages(page);
  const started = start();
  await settle();
  return { ...started, page };
}

const TEXT = "# Menu\n\nClick the big button now.\nThen save your work.\n";

function guide(name = "docs/guide.md", text = TEXT): FakeDocument {
  return openPage(text, name);
}

function validate(argument?: unknown): Promise<unknown> {
  const command = registered.find(({ id }) => id === "tulis.validate");
  if (command === undefined) throw new Error("No command.");
  return Promise.resolve(command.run(argument));
}

function checks(started: Started): CheckRequest[] {
  return started.workers.at(-1)?.checks ?? [];
}

/** Sends the check's answer once it has reached the worker. */
async function answer(
  started: Started,
  number: number,
  outcome: CheckOutcome,
): Promise<void> {
  await settle();
  const request = checks(started)[number];
  if (request === undefined) throw new Error("No such check.");
  started.workers
    .at(-1)
    ?.emit("message", { kind: "check-reply", id: request.id, outcome });
  await settle();
}

/** A flag on the first place these words appear. */
function on(
  page: FakeDocument,
  words: string,
  level: PageFlag["level"] = "strong",
): PageFlag {
  const text = page.getText();
  const from = text.indexOf(words);
  if (from < 0) throw new Error("No such words.");
  return makeFlag({
    level,
    start: placeAt(text, from),
    end: placeAt(text, from + words.length),
  });
}

function both(page: FakeDocument): PageFlag[] {
  return [on(page, "big button"), on(page, "save your work", "hint")];
}

function checked(
  flags: readonly PageFlag[],
  lines: "changed" | "all" = "changed",
): CheckOutcome {
  return { kind: "checked", lines, flags, notes: [] };
}

/** The words highlighted at each level in an editor. */
function drawn(editor: FakeEditor) {
  const text = editor.document.getText();
  const [strong, hint] = decorationTypes.map(({ type }) =>
    (editor.drawn.get(type) ?? []).map((range) =>
      text.slice(offsetAt(text, range.start), offsetAt(text, range.end)),
    ),
  );
  return { strong: strong ?? [], hint: hint ?? [] };
}

const NOTHING = { strong: [], hint: [] };
const BOTH = { strong: ["big button"], hint: ["save your work"] };

/** Shows a page again and says what is highlighted there. */
function look(page: FakeDocument) {
  const [editor] = showPages(page);
  if (editor === undefined) throw new Error("No editor.");
  return drawn(editor);
}

/** What the page's status bar item says, or undefined when it is hidden. */
function status(): string | undefined {
  const record = statusBarItems.find(
    ({ item }) => item.command === "tulis.showFlags",
  );
  return record?.shown === true ? record.item.text : undefined;
}

function messages(): string[] {
  return informationMessages.map(({ message }) => message);
}

function logLines(): string[] {
  return (channels[0]?.levels ?? []).filter((line) => line.startsWith("warn"));
}

/** Types these words at the start of a line. */
function type(page: FakeDocument, line: number, text: string): void {
  const at = { line, character: 0 };
  editPage(page, [{ range: { start: at, end: at }, text }]);
}

const CHECKING = "Tulis: checking...";
const LEARNING = "Tulis: learning your house style...";
const TWO_FLAGS = "Tulis: 2 flags (1 strong, 1 hint)";

beforeEach(() => {
  reset();
  slow = [];
  state.folders = [folder("docs")];
  // Listed, but with no path to give. Without one Tulis waits for it.
  state.extension = {
    isActive: true,
    exports: undefined,
    activate: () => Promise.resolve(undefined),
  };
});

describe("Validate", () => {
  it("sends the text in the editor and shows what comes back", async () => {
    const page = guide("docs/sub/guide.md");
    type(page, 0, "Unsaved. ");
    const started = await ready(page);
    const [editor] = showPages(page);
    const done = validate();
    expect(status()).toBe(CHECKING);
    await settle();
    expect(checks(started)).toMatchObject([
      {
        folder: resolve("docs"),
        file: resolve("docs/sub/guide.md"),
        text: `Unsaved. ${TEXT}`,
        count: true,
      },
    ]);
    const flags = both(page);
    await answer(started, 0, checked(flags));
    await expect(done).resolves.toEqual(flags);
    expect(editor && drawn(editor)).toEqual(BOTH);
    expect(status()).toBe(TWO_FLAGS);
    expect(messages()).toEqual([]);
    expect(logLines()).toEqual([]);
  });

  it("checks an MDX page", async () => {
    const started = await ready(guide("docs/guide.mdx"));
    void validate();
    await settle();
    expect(checks(started)).toHaveLength(1);
  });

  it.each([
    ["changed", "Tulis: no flags on the lines you changed"],
    ["all", "Tulis: no flags on this page"],
  ] as const)("says when the %s lines have no flags", async (lines, text) => {
    const started = await ready();
    const done = validate();
    await answer(started, 0, checked([], lines));
    await expect(done).resolves.toEqual([]);
    expect(status()).toBe(text);
  });

  it("counts again when typing drops highlights", async () => {
    const started = await ready();
    void validate();
    await answer(started, 0, checked(both(started.page)));
    type(started.page, 2, "X");
    expect(status()).toBe(TWO_FLAGS);
    const word = on(started.page, "button");
    editPage(started.page, [{ range: word, text: "knob" }]);
    expect(status()).toBe("Tulis: 1 flag (1 hint)");
    editPage(started.page, [{ range: on(started.page, "save"), text: "keep" }]);
    expect(status()).toBe("Tulis: no flags left");
    expect(statusBarItems[0]?.item.accessibilityInformation?.label).toBe(
      "Tulis: no flags left",
    );
  });
});

describe("a page that can't be checked", () => {
  it.each<[NotCheckedReason, string]>([
    [{ kind: "not-markdown" }, "Not checked: not a Markdown page."],
    [{ kind: "missing" }, "Not checked: save the page first."],
    [
      { kind: "too-large", size: 1_258_291, limit: 1_048_576 },
      "Not checked: 1.2 MB, over the 1 MB limit (maxFileSize in .tulis/config.yaml).",
    ],
    [{ kind: "invalid-mdx", line: 12 }, "Not checked: MDX error on line 12."],
  ])("loses its highlights and says why: %j", async (reason, message) => {
    const started = await ready();
    void validate();
    await answer(started, 0, checked(both(started.page)));
    type(started.page, 0, "x");
    const done = validate();
    // The old ones stay until the answer comes.
    expect(look(started.page)).toEqual(BOTH);
    await answer(started, 1, { kind: "not-checked", reason });
    await expect(done).resolves.toBeUndefined();
    expect(look(started.page)).toEqual(NOTHING);
    expect(status()).toBeUndefined();
    expect(informationMessages).toEqual([{ message, buttons: [] }]);
    expect(logLines()).toEqual([]);
  });

  it.each([
    ["not-a-repo", "Not checked: this folder isn't a git repo."],
    [
      "no-git",
      "Not checked: Tulis needs Git 2.25 or later and couldn't use one.",
    ],
    ["no-prod-branch", "Not checked: can't find the main branch."],
    [
      "team-file",
      'Not checked: a file in .tulis needs fixing. Run "tulis index" in a terminal to see what\'s wrong.',
    ],
  ] as const)("logs one line when it fails: %s", async (problem, message) => {
    const started = await ready();
    void validate();
    await answer(started, 0, {
      kind: "failed",
      problem,
      errorName: undefined,
    });
    const buttons = problem === "no-prod-branch" ? ["Choose Branch"] : [];
    expect(informationMessages).toEqual([{ message, buttons }]);
    expect(logLines()).toEqual(["warn: docs: couldn't check a page."]);
    expect(status()).toBeUndefined();
  });

  it.each([
    [undefined, 0],
    ["Show Log", 1],
  ])("offers the log for other failures: %s", async (pressed, shown) => {
    state.answer = pressed;
    const started = await ready(guide("docs/secret.md"));
    void validate();
    await answer(started, 0, {
      kind: "failed",
      problem: "other",
      errorName: "TypeError",
    });
    expect(informationMessages).toEqual([
      {
        message: "Not checked: something went wrong. See the Tulis log.",
        buttons: ["Show Log"],
      },
    ]);
    expect(channels[0]?.shown).toBe(shown);
    expect(logLines()).toEqual([
      "warn: docs: couldn't check a page (TypeError).",
    ]);
  });

  const outside = "Not checked: open the folder this page is in first.";

  it.each([
    [
      "is not Markdown",
      () => openPage(TEXT, "docs/notes.txt"),
      "Not checked: not a Markdown page.",
    ],
    [
      "was never saved",
      () => openPage(TEXT, "docs/new.md", { scheme: "untitled" }),
      "Not checked: save the page first.",
    ],
    ["is in no open folder", () => openPage(TEXT, "elsewhere/a.md"), outside],
    [
      "is not on disk",
      () => openPage(TEXT, "docs/a.md", { scheme: "git" }),
      outside,
    ],
  ])("is not sent when it %s", async (_name, open, message) => {
    const started = await ready(open());
    await expect(validate()).resolves.toBeUndefined();
    await settle();
    expect(checks(started)).toEqual([]);
    expect(messages()).toEqual([message]);
    expect(status()).toBeUndefined();
  });

  it("is not sent from a folder that is not on disk", async () => {
    state.folders = [folder("docs", "vscode-vfs")];
    const started = await ready(
      openPage(TEXT, "docs/a.md", { scheme: "vscode-vfs" }),
    );
    await expect(validate()).resolves.toBeUndefined();
    expect(checks(started)).toEqual([]);
    expect(messages()).toEqual([outside]);
  });

  it("asks for a page when none is active", async () => {
    const started = start();
    await expect(validate()).resolves.toBeUndefined();
    await settle();
    expect(checks(started)).toEqual([]);
    expect(messages()).toEqual([
      "Open a Markdown or MDX page first, then run Validate.",
    ]);
  });

  it("loses its highlights once its folder is closed", async () => {
    const started = await ready();
    void validate();
    await answer(started, 0, checked(both(started.page)));
    changeFolders({ removed: [...(state.folders ?? [])] });
    await validate();
    expect(look(started.page)).toEqual(NOTHING);
    expect(status()).toBeUndefined();
    expect(messages()).toEqual([outside]);
  });

  it("drops a running check once it is refused", async () => {
    const started = await ready();
    const running = validate();
    await settle();
    changeFolders({ removed: [...(state.folders ?? [])] });
    await validate();
    expect(status()).toBeUndefined();
    await answer(started, 0, checked(both(started.page)));
    await expect(running).resolves.toBeUndefined();
    expect(look(started.page)).toEqual(NOTHING);
    expect(messages()).toEqual([outside]);
  });
});

describe("while waiting", () => {
  it("moves the flags with what is typed, event by event", async () => {
    const started = await ready();
    const flags = both(started.page);
    const done = validate();
    // The second edit is on the line that the first one moved down.
    type(started.page, 0, "One more line.\n");
    type(started.page, 3, "Now ");
    await answer(started, 0, checked(flags));
    expect(look(started.page)).toEqual(BOTH);
    await expect(done).resolves.toHaveLength(2);
  });

  it("keeps the flags when only the line endings change", async () => {
    const started = await ready();
    const flags = both(started.page);
    const done = validate();
    changeLineEndings(started.page);
    type(started.page, 2, "Now ");
    changeLineEndings(started.page);
    await answer(started, 0, checked(flags));
    await expect(done).resolves.toHaveLength(2);
    expect(look(started.page)).toEqual(BOTH);
    expect(status()).toBe(TWO_FLAGS);
  });

  it("drops the flags when the whole page is replaced", async () => {
    const started = await ready();
    const flags = both(started.page);
    const done = validate();
    changeLineEndings(started.page);
    // Replaced with its own text, and the line endings stay as they are.
    const text = started.page.getText();
    const range = { start: placeAt(text, 0), end: placeAt(text, text.length) };
    editPage(started.page, [{ range, text }]);
    await answer(started, 0, checked(flags));
    await expect(done).resolves.toEqual([]);
  });

  it("drops a flag whose words were edited", async () => {
    const started = await ready(guide("docs/guide.md", "Click the button.\n"));
    const flag = on(started.page, "button");
    const done = validate();
    editPage(started.page, [{ range: flag, text: "knob" }]);
    await answer(started, 0, checked([flag]));
    await expect(done).resolves.toEqual([]);
    expect(look(started.page)).toEqual(NOTHING);
    expect(status()).toBe("Tulis: no flags left");
  });

  it("ignores a second click while the text is the same", async () => {
    const started = await ready();
    type(started.page, 0, "x");
    const first = validate();
    const second = validate();
    await settle();
    expect(checks(started)).toHaveLength(1);
    const flags = both(started.page);
    await answer(started, 0, checked(flags));
    await expect(first).resolves.toEqual(flags);
    await expect(second).resolves.toEqual(flags);
    void validate();
    await settle();
    expect(checks(started)).toHaveLength(2);
  });

  it.each([
    ["before", [0, 1]],
    ["after", [1, 0]],
  ])("drops the older answer that comes %s the newer", async (_when, order) => {
    const started = await ready();
    const older = validate();
    type(started.page, 0, "x");
    const newer = validate();
    await settle();
    expect(checks(started).map(({ text }) => text)).toEqual([TEXT, `x${TEXT}`]);
    const outcomes = [
      checked([on(started.page, "Menu")]),
      checked(both(started.page)),
    ];
    for (const number of order) {
      const outcome = outcomes[number];
      if (outcome !== undefined) await answer(started, number, outcome);
    }
    await expect(older).resolves.toBeUndefined();
    await expect(newer).resolves.toHaveLength(2);
    expect(look(started.page)).toEqual(BOTH);
    expect(status()).toBe(TWO_FLAGS);
  });

  it("gives a page that was closed nothing", async () => {
    const started = await ready();
    const done = validate();
    await settle();
    closePage(started.page);
    expect(status()).toBeUndefined();
    await answer(started, 0, {
      kind: "failed",
      problem: "other",
      errorName: undefined,
    });
    await expect(done).resolves.toBeUndefined();
    expect(look(started.page)).toEqual(NOTHING);
    expect(status()).toBeUndefined();
    expect(messages()).toEqual([]);
    expect(logLines()).toEqual([]);
  });

  // A language change closes a page and opens the same one again.
  it("drops the answer for a page closed and opened again", async () => {
    const started = await ready();
    const older = validate();
    await settle();
    closePage(started.page);
    showPages(started.page);
    await answer(started, 0, checked(both(started.page)));
    await expect(older).resolves.toBeUndefined();
    expect(look(started.page)).toEqual(NOTHING);
    expect(status()).toBeUndefined();
    // The same text is sent again, and this answer counts.
    const newer = validate();
    await answer(started, 1, checked(both(started.page)));
    await expect(newer).resolves.toHaveLength(2);
    expect(look(started.page)).toEqual(BOTH);
  });

  it("forgets the result of a page that is closed", async () => {
    const started = await ready();
    void validate();
    await answer(started, 0, checked([]));
    closePage(started.page);
    expect(status()).toBeUndefined();
    showPages(started.page);
    expect(status()).toBeUndefined();
  });
});

describe("learning", () => {
  it("is shown until the folder is learned, then checking", async () => {
    slow = ["docs"];
    const started = await ready();
    void validate();
    expect(status()).toBe(LEARNING);
    await settle();
    expect(status()).toBe(LEARNING);
    started.workers[0]?.learn();
    await settle();
    expect(status()).toBe(CHECKING);
    await answer(started, 0, checked(both(started.page)));
    expect(status()).toBe(TWO_FLAGS);
  });

  it("is told apart for two folders", async () => {
    state.folders = [folder("docs"), folder("two")];
    slow = ["two"];
    const first = guide();
    const second = guide("two/guide.md");
    const started = await ready(first);
    void validate();
    expect(status()).toBe(CHECKING);
    showPages(second);
    expect(status()).toBeUndefined();
    void validate();
    expect(status()).toBe(LEARNING);
    await settle();
    expect(checks(started).map((check) => check.folder)).toEqual([
      resolve("docs"),
      resolve("two"),
    ]);
    showPages(first);
    expect(status()).toBe(CHECKING);
  });
});

describe("the status bar item", () => {
  it("follows the writer from page to page", async () => {
    const other = guide("docs/other.md");
    const started = await ready();
    void validate();
    await answer(started, 0, checked(both(started.page)));
    showPages(other);
    expect(status()).toBeUndefined();
    void validate();
    expect(status()).toBe(CHECKING);
    showPages(started.page);
    expect(status()).toBe(TWO_FLAGS);
    focusEditor(undefined);
    expect(status()).toBeUndefined();
    // The answer for a page that is not active leaves the item alone.
    showPages(started.page);
    await answer(started, 1, checked([]));
    expect(status()).toBe(TWO_FLAGS);
    showPages(other);
    expect(status()).toBe("Tulis: no flags on the lines you changed");
    expect(statusBarItems).toHaveLength(1);
  });
});

describe("the page to check", () => {
  async function two() {
    const active = guide("docs/active.md");
    const beside = guide("docs/beside.md");
    const started = start();
    showPages(active, beside);
    await settle();
    return { started, active, beside };
  }

  it("is the one whose title button was clicked", async () => {
    const { started, beside } = await two();
    void validate(beside.uri);
    await settle();
    expect(checks(started).map(({ file }) => file)).toEqual([
      beside.uri.fsPath,
    ]);
    // The active page is another one, so there is nothing to say about it.
    expect(status()).toBeUndefined();
  });

  it.each<[string, (beside: FakeDocument) => unknown]>([
    ["a page that is not on screen", () => guide("docs/hidden.md").uri],
    // As the old side of a comparison has.
    ["another scheme", ({ uri }) => new Uri("git", uri.fsPath)],
    ["text", ({ uri }) => uri.toString()],
    ["something like an address", ({ uri }) => ({ fsPath: uri.fsPath })],
    ["nothing", () => null],
  ])("is the active one when given %s", async (_name, argument) => {
    const { started, active, beside } = await two();
    void validate(argument(beside));
    await settle();
    expect(checks(started).map(({ file }) => file)).toEqual([
      active.uri.fsPath,
    ]);
  });
});

describe("before the folder is trusted", () => {
  it("only says it is paused, then works after trust", async () => {
    state.trusted = false;
    const page = guide();
    showPages(page);
    const started = start();
    await expect(validate(page.uri)).resolves.toBeUndefined();
    await settle();
    expect(messages()).toEqual([
      "Tulis is paused until you trust this folder.",
    ]);
    expect(started.workers).toEqual([]);
    expect(folderReads).toEqual([]);
    expect(lookups).toEqual([]);
    expect(pageListenerCount()).toBe(0);
    expect(decorationTypes).toEqual([]);

    grantTrust();
    await settle();
    void validate();
    await answer(started, 0, checked(both(page)));
    expect(look(page)).toEqual(BOTH);
    expect(status()).toBe(TWO_FLAGS);
    expect(messages()).toHaveLength(1);
  });
});

describe("when Tulis is closed or stops", () => {
  it("says nothing about a check that was running", async () => {
    const started = await ready();
    const done = validate();
    await settle();
    started.dispose();
    await expect(done).resolves.toBeUndefined();
    await settle();
    expect(messages()).toEqual([]);
    expect(status()).toBeUndefined();
    expect(pageListenerCount()).toBe(0);
    expect(decorationTypes.map(({ disposed }) => disposed)).toEqual([
      true,
      true,
    ]);
    expect(statusBarItems[0]?.disposed).toBe(true);
  });

  it("says nothing when closed before git was found", async () => {
    showPages(guide());
    const started = start();
    const done = validate();
    started.dispose();
    await expect(done).resolves.toBeUndefined();
    expect(started.workers).toEqual([]);
    expect(messages()).toEqual([]);
  });

  async function crash(started: Started): Promise<void> {
    started.workers.at(-1)?.emit("error", new Error("text from a repo"));
    await settle();
  }

  it("tells the writer once, and again for each later click", async () => {
    const started = await ready();
    void validate();
    await answer(started, 0, checked(both(started.page)));
    const running = validate();
    type(started.page, 0, "x");
    const newer = validate();
    await settle();
    await crash(started);
    await crash(started);
    await expect(running).resolves.toBeUndefined();
    await expect(newer).resolves.toBeUndefined();
    expect(errorMessages).toHaveLength(1);
    expect(look(started.page)).toEqual(NOTHING);
    expect(status()).toBeUndefined();

    state.answer = "Show Log";
    await expect(validate()).resolves.toBeUndefined();
    await settle();
    expect(errorMessages[1]).toEqual({
      message: "Tulis stopped working. Reload the window to start it again.",
      buttons: ["Show Log"],
    });
    expect(channels[0]?.shown).toBe(1);
    expect(messages()).toEqual([]);
    expect(started.workers).toHaveLength(2);
  });

  it("clears a page that is clicked after it stopped", async () => {
    const started = await ready();
    void validate();
    await answer(started, 0, checked(both(started.page)));
    await crash(started);
    await crash(started);
    expect(look(started.page)).toEqual(BOTH);
    await validate();
    expect(look(started.page)).toEqual(NOTHING);
    expect(status()).toBeUndefined();
  });

  it("goes on while a message is left open", async () => {
    state.silent = true;
    const started = await ready();
    const first = validate();
    await answer(started, 0, {
      kind: "failed",
      problem: "other",
      errorName: undefined,
    });
    await expect(first).resolves.toBeUndefined();
    const second = validate();
    await answer(started, 1, {
      kind: "not-checked",
      reason: { kind: "too-deep" },
    });
    await expect(second).resolves.toBeUndefined();
    const third = validate();
    await answer(started, 2, checked(both(started.page)));
    await expect(third).resolves.toHaveLength(2);
    expect(status()).toBe(TWO_FLAGS);
  });
});

interface StatusReader extends Pick<Validator, "onDidChange"> {
  status(page: FakeDocument): string | undefined;
}

describe("createValidator", () => {
  function create(check: () => Promise<HostCheckOutcome | undefined>) {
    const validator = createValidator({
      check,
      learning: () => undefined,
      highlights: createHighlights(),
      log: window.createOutputChannel("Tulis", { log: true }),
      isStopped: () => false,
      showStopped: () => undefined,
      chooseBranch: () => undefined,
    });
    showPages(guide());
    return validator;
  }

  it("says when a learning's numbers start and end, not each step", () => {
    let progress: { done: number; total: number } | undefined;
    let step: (folder: string) => void = () => undefined;
    const validator = createValidator({
      check: () => Promise.resolve(undefined),
      learning: () => undefined,
      progress: () => progress,
      onProgress: (listener) => {
        step = listener;
        return { dispose: () => undefined };
      },
      highlights: createHighlights(),
      log: window.createOutputChannel("Tulis", { log: true }),
      isStopped: () => false,
      showStopped: () => undefined,
      chooseBranch: () => undefined,
    });
    let changes = 0;
    validator.onDidChange(() => {
      changes += 1;
    });
    const at = (done: number | undefined) => {
      progress = done === undefined ? undefined : { done, total: 9 };
      step(resolve("docs"));
      return changes;
    };
    expect([at(0), at(4), at(9), at(undefined)]).toEqual([1, 1, 1, 2]);
    // The same again for a second learning.
    expect([at(0), at(4), at(undefined)]).toEqual([3, 3, 4]);
    validator.dispose();
  });

  it("gives a page's status text, and says when it changes", async () => {
    let reply: (outcome: HostCheckOutcome) => void = () => undefined;
    const validator = create(
      () =>
        new Promise((done) => {
          reply = done;
        }),
    );
    const shown = window.activeTextEditor?.document;
    if (shown === undefined) throw new Error("No page.");
    const page: FakeDocument = shown;
    const reader: StatusReader = validator;
    const seen: (string | undefined)[] = [];
    const listener = reader.onDidChange(() => {
      seen.push(reader.status(page));
    });
    expect(reader.status(page)).toBeUndefined();
    const done = validator.validate(undefined);
    reply(checked(both(page)));
    await done;
    expect(seen).toEqual([CHECKING, TWO_FLAGS]);
    editPage(page, [{ range: on(page, "big"), text: "" }]);
    expect(seen.at(-1)).toBe("Tulis: 1 flag (1 hint)");
    closePage(page);
    expect(seen.at(-1)).toBeUndefined();
    expect(seen).toHaveLength(4);
    listener.dispose();
    void validator.validate(undefined);
    expect(seen).toHaveLength(4);
    expect(reader.status(page)).toBe(CHECKING);
  });

  it("says when a check is dropped and when learning is over", async () => {
    let learned: () => void = () => undefined;
    const learning = new Promise<void>((done) => {
      learned = done;
    });
    let waiting = true;
    const validator = createValidator({
      check: () => Promise.resolve(undefined),
      learning: () => (waiting ? learning : undefined),
      highlights: createHighlights(),
      log: window.createOutputChannel("Tulis", { log: true }),
      isStopped: () => false,
      showStopped: () => undefined,
      chooseBranch: () => undefined,
    });
    const page: FakeDocument = guide();
    showPages(page);
    const reader: StatusReader = validator;
    const seen: (string | undefined)[] = [];
    reader.onDidChange(() => {
      seen.push(reader.status(page));
    });
    const done = validator.validate(undefined);
    waiting = false;
    learned();
    await done;
    await settle();
    expect(seen).toContain(CHECKING);
    expect(seen.at(-1)).toBeUndefined();
    expect(seen[0]).toBe(LEARNING);
  });

  it("tells nobody when learning ends after it is closed", async () => {
    let learned: () => void = () => undefined;
    const learning = new Promise<void>((done) => {
      learned = done;
    });
    const validator = createValidator({
      check: () => new Promise(() => undefined),
      learning: () => learning,
      highlights: createHighlights(),
      log: window.createOutputChannel("Tulis", { log: true }),
      isStopped: () => false,
      showStopped: () => undefined,
      chooseBranch: () => undefined,
    });
    showPages(guide());
    let calls = 0;
    validator.onDidChange(() => {
      calls += 1;
    });
    void validator.validate(undefined);
    expect(calls).toBe(1);
    validator.dispose();
    learned();
    await settle();
    expect(calls).toBe(1);
  });

  it("reports a check that could not be made", async () => {
    const { validate: click } = create(() =>
      Promise.reject(new Error("text from a repo")),
    );
    await expect(click(undefined)).resolves.toBeUndefined();
    expect(messages()).toEqual([
      "Not checked: something went wrong. See the Tulis log.",
    ]);
    expect(logLines()).toEqual(["warn: docs: couldn't check a page."]);
  });

  it("says nothing about an answer that comes after it is closed", async () => {
    const outcome = {
      kind: "failed",
      problem: "other",
      errorName: undefined,
    } as const;
    const { validate: click, dispose } = create(() => Promise.resolve(outcome));
    const done = click(undefined);
    dispose();
    await expect(done).resolves.toBeUndefined();
    expect(messages()).toEqual([]);
    expect(logLines()).toEqual([]);
  });

  // A rejection that nothing catches fails the test run.
  it.each(["no-git", "other"] as const)(
    "goes on when a message can't be shown: %s",
    async (problem) => {
      state.failing = true;
      const { validate: click } = create(() =>
        Promise.resolve({ kind: "failed", problem, errorName: undefined }),
      );
      await expect(click(undefined)).resolves.toBeUndefined();
      await settle();
      expect(messages()).toHaveLength(1);
    },
  );
});

describe("a re-check after a fix", () => {
  interface PageValidator extends Pick<Validator, "validate" | "dispose"> {
    recheckAfterFix(page: FakeDocument): Checked;
  }

  interface Asked {
    readonly page: PageToCheck;
    readonly reply: (outcome: HostCheckOutcome | undefined) => void;
    readonly fail: (error: Error) => void;
  }

  let asked: Asked[];
  let validator: PageValidator;
  let page: FakeDocument;
  let stopped: boolean;

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    asked = [];
    stopped = false;
    validator = createValidator({
      check: (sent) =>
        new Promise((reply, fail) => {
          asked.push({ page: sent, reply, fail });
        }),
      learning: () => undefined,
      highlights: createHighlights(),
      log: window.createOutputChannel("Tulis", { log: true }),
      isStopped: () => stopped,
      showStopped: () => undefined,
      chooseBranch: () => undefined,
    });
    page = guide();
    showPages(page);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  async function reply(
    number: number,
    outcome: HostCheckOutcome | undefined,
  ): Promise<void> {
    const request = asked[number];
    if (request === undefined) throw new Error("No such check.");
    request.reply(outcome);
    await settle();
  }

  async function validated(): Promise<void> {
    void validator.validate(undefined);
    await reply(0, checked(both(page)));
  }

  function counts(): boolean[] {
    return asked.map(({ page: sent }) => sent.count);
  }

  function shown() {
    const [editor] = showPages(page);
    if (editor === undefined) throw new Error("No editor.");
    return drawn(editor);
  }

  function undo(reason: 1 | 2 = 1): void {
    const at = { line: 0, character: 0 };
    editPage(page, [{ range: { start: at, end: at }, text: "u" }], reason);
  }

  it("counts the writer's own check only", async () => {
    await validated();
    void validator.recheckAfterFix(page);
    expect(counts()).toEqual([true, false]);
  });

  it("replaces the flags, and keeps the count while it runs", async () => {
    await validated();
    type(page, 0, "x");
    const done = validator.recheckAfterFix(page);
    expect(asked[1]?.page.text).toBe(`x${TEXT}`);
    expect(status()).toBe(TWO_FLAGS);
    expect(shown()).toEqual(BOTH);
    // Typed while it runs: the old flags move, and so do the new ones.
    type(page, 2, "Now ");
    expect(shown()).toEqual(BOTH);
    const fresh = [on(page, "Then")];
    type(page, 0, "More.\n");
    await reply(1, checked(fresh));
    await expect(done).resolves.toHaveLength(1);
    expect(shown()).toEqual({ strong: ["Then"], hint: [] });
    expect(status()).toBe("Tulis: 1 flag (1 strong)");
    expect(messages()).toEqual([]);
  });

  it.each<[string, () => unknown]>([
    ["has no result", () => undefined],
    [
      "is still being checked for the first time",
      () => validator.validate(undefined),
    ],
  ])("does nothing for a page that %s", async (_name, first) => {
    void first();
    const before = asked.length;
    const done = validator.recheckAfterFix(page);
    if (before > 0) await reply(0, undefined);
    await expect(done).resolves.toBeUndefined();
    expect(asked).toHaveLength(before);
  });

  it.each<[string, HostCheckOutcome | undefined]>([
    ["not checked", { kind: "not-checked", reason: { kind: "too-deep" } }],
    ["stopped", { kind: "stopped" }],
    ["unanswered", undefined],
  ])("changes and shows nothing when it is %s", async (_name, outcome) => {
    await validated();
    const done = validator.recheckAfterFix(page);
    await reply(1, outcome);
    await expect(done).resolves.toBeUndefined();
    expect(shown()).toEqual(BOTH);
    expect(status()).toBe(TWO_FLAGS);
    expect(messages()).toEqual([]);
    expect(logLines()).toEqual([]);
  });

  it("only tells the log when it fails", async () => {
    await validated();
    const failed = validator.recheckAfterFix(page);
    await reply(1, {
      kind: "failed",
      problem: "other",
      errorName: "TypeError",
    });
    await expect(failed).resolves.toBeUndefined();
    const thrown = validator.recheckAfterFix(page);
    asked[2]?.fail(new Error(TEXT));
    await expect(thrown).resolves.toBeUndefined();
    expect(logLines()).toEqual([
      "warn: docs: couldn't check a page (TypeError).",
      "warn: docs: couldn't check a page.",
    ]);
    expect(shown()).toEqual(BOTH);
    expect(status()).toBe(TWO_FLAGS);
    expect(messages()).toEqual([]);
  });

  it("is not sent once Tulis has stopped, or the folder is closed", async () => {
    await validated();
    stopped = true;
    await expect(validator.recheckAfterFix(page)).resolves.toBeUndefined();
    stopped = false;
    state.folders = [];
    await expect(validator.recheckAfterFix(page)).resolves.toBeUndefined();
    expect(asked).toHaveLength(1);
    expect(shown()).toEqual(BOTH);
    expect(messages()).toEqual([]);
  });

  it("waits for a running check, and runs once for several", async () => {
    await validated();
    void validator.recheckAfterFix(page);
    const second = validator.recheckAfterFix(page);
    const third = validator.recheckAfterFix(page);
    expect(asked).toHaveLength(2);
    await reply(1, checked(both(page)));
    expect(counts()).toEqual([true, false, false]);
    await reply(2, checked([]));
    await expect(second).resolves.toEqual([]);
    await expect(third).resolves.toEqual([]);
    expect(asked).toHaveLength(3);
  });

  it("waits for the writer's own check too", async () => {
    await validated();
    void validator.validate(undefined);
    void validator.recheckAfterFix(page);
    expect(asked).toHaveLength(2);
    await reply(1, checked(both(page)));
    expect(counts()).toEqual([true, true, false]);
  });

  it("never answers a click, which starts its own check", async () => {
    await validated();
    const quiet = validator.recheckAfterFix(page);
    const click = validator.validate(undefined);
    expect(counts()).toEqual([true, false, true]);
    expect(status()).toBe(CHECKING);
    await reply(1, checked([]));
    await expect(quiet).resolves.toBeUndefined();
    expect(status()).toBe(CHECKING);
    await reply(2, { kind: "not-checked", reason: { kind: "too-deep" } });
    await expect(click).resolves.toBeUndefined();
    expect(messages()).toEqual(["Not checked: Markdown nested too deeply."]);
    expect(shown()).toEqual(NOTHING);
  });

  it("waits on for a click made while it was waiting", async () => {
    await validated();
    void validator.recheckAfterFix(page);
    void validator.recheckAfterFix(page);
    void validator.validate(undefined);
    await reply(1, checked([]));
    expect(counts()).toEqual([true, false, true]);
    await reply(2, checked(both(page)));
    expect(counts()).toEqual([true, false, true, false]);
  });

  it.each([
    ["Undo", 1],
    ["Redo", 2],
  ] as const)("follows %s once the writer pauses", async (_name, reason) => {
    await validated();
    void validator.recheckAfterFix(page);
    await reply(1, checked(both(page)));
    undo(reason);
    vi.advanceTimersByTime(299);
    expect(asked).toHaveLength(2);
    vi.advanceTimersByTime(1);
    expect(counts()).toEqual([true, false, false]);
    // The pause is over, so typing does not start another one.
    await reply(2, checked(both(page)));
    type(page, 0, "x");
    vi.advanceTimersByTime(1000);
    expect(asked).toHaveLength(3);
  });

  it("starts the pause again with each edit", async () => {
    await validated();
    void validator.recheckAfterFix(page);
    await reply(1, checked(both(page)));
    undo();
    vi.advanceTimersByTime(200);
    undo();
    vi.advanceTimersByTime(200);
    type(page, 0, "x");
    vi.advanceTimersByTime(200);
    // Saving sends an event with no changes.
    editPage(page, []);
    vi.advanceTimersByTime(99);
    expect(asked).toHaveLength(2);
    vi.advanceTimersByTime(1);
    expect(asked).toHaveLength(3);
    expect(asked[2]?.page.text).toBe(`xuu${TEXT}`);
  });

  it("does not follow typing, or an undo before any fix", async () => {
    await validated();
    undo();
    vi.advanceTimersByTime(1000);
    expect(asked).toHaveLength(1);
    void validator.recheckAfterFix(page);
    await reply(1, checked(both(page)));
    type(page, 0, "x");
    vi.advanceTimersByTime(1000);
    expect(asked).toHaveLength(2);
  });

  it.each<[string, () => unknown]>([
    [
      "closed",
      () => {
        closePage(page);
      },
    ],
    [
      "dropped",
      () => {
        stopped = true;
        void validator.validate(undefined);
        stopped = false;
      },
    ],
    [
      "given to a disposed validator",
      () => {
        validator.dispose();
      },
    ],
  ])("is forgotten when the page is %s", async (_name, end) => {
    await validated();
    void validator.recheckAfterFix(page);
    const waiting = validator.recheckAfterFix(page);
    undo();
    end();
    expect(vi.getTimerCount()).toBe(0);
    await reply(1, checked(both(page)));
    await expect(waiting).resolves.toBeUndefined();
    vi.advanceTimersByTime(1000);
    // There is no result left to replace.
    void validator.recheckAfterFix(page);
    expect(asked).toHaveLength(2);
    expect(messages()).toEqual([]);
  });

  it("forgets a pause when the page is closed and opened again", async () => {
    await validated();
    void validator.recheckAfterFix(page);
    await reply(1, checked(both(page)));
    undo();
    closePage(page);
    void validator.validate(undefined);
    await reply(2, checked(both(page)));
    type(page, 0, "x");
    vi.advanceTimersByTime(1000);
    expect(asked).toHaveLength(3);
  });

  it("does not run a waiting re-check for the page opened again", async () => {
    await validated();
    void validator.recheckAfterFix(page);
    const waiting = validator.recheckAfterFix(page);
    closePage(page);
    void validator.validate(undefined);
    await reply(2, checked(both(page)));
    await reply(1, checked([]));
    expect(asked).toHaveLength(3);
    await expect(waiting).resolves.toBeUndefined();
    expect(shown()).toEqual(BOTH);
  });

  it("forgets the fix when the page is closed and opened again", async () => {
    await validated();
    void validator.recheckAfterFix(page);
    await reply(1, checked(both(page)));
    closePage(page);
    void validator.validate(undefined);
    await reply(2, checked(both(page)));
    undo();
    vi.advanceTimersByTime(1000);
    expect(asked).toHaveLength(3);
  });

  it.each<[string, () => unknown]>([
    [
      "the page is closed",
      () => {
        closePage(page);
      },
    ],
    [
      "Tulis is closed",
      () => {
        validator.dispose();
      },
    ],
  ])("gives nothing when %s while it runs", async (_name, end) => {
    await validated();
    const done = validator.recheckAfterFix(page);
    end();
    await reply(1, checked([]));
    await expect(done).resolves.toBeUndefined();
    expect(status()).toBeUndefined();
  });
});

describe("the numbers while a folder is learned", () => {
  const COUNTING = "Tulis: learning your house style (240 / 1,200 docs)";

  async function learningDocs() {
    slow = ["docs"];
    const started = await ready();
    const [editor] = showPages(started.page);
    const worker = started.workers[0];
    if (editor === undefined || worker === undefined) {
      throw new Error("Not started.");
    }
    return { ...started, editor, worker };
  }

  function label(): string | undefined {
    return statusBarItems[0]?.item.accessibilityInformation?.label;
  }

  function panel() {
    const provider = webviewProviders.at(-1)?.provider;
    if (typeof provider !== "object" || provider === null) {
      throw new Error("No panel.");
    }
    const view = createWebviewView();
    (provider as { resolveWebviewView(v: unknown): void }).resolveWebviewView(
      view.view,
    );
    view.receive({ kind: "ready" });
    return view;
  }

  it("show nothing until they come, as with a saved index", async () => {
    const { worker } = await learningDocs();
    expect(status()).toBeUndefined();
    worker.learn();
    await settle();
    expect(statusBarItems).toEqual([]);
  });

  it("are in the status bar, and not in what is read out", async () => {
    const { worker } = await learningDocs();
    worker.step(240, 1_200);
    expect(status()).toBe(COUNTING);
    expect(label()).toBe(LEARNING);
    worker.step(1_200, 1_200);
    expect(status()).toBe(
      "Tulis: learning your house style (1,200 / 1,200 docs)",
    );
    expect(label()).toBe(LEARNING);
    worker.learn();
    await settle();
    expect(status()).toBeUndefined();
  });

  it("are added to a Validate that waits", async () => {
    const started = await learningDocs();
    void validate();
    expect(status()).toBe(LEARNING);
    started.worker.step(240, 1_200);
    expect(status()).toBe(COUNTING);
    expect(label()).toBe(LEARNING);
    started.worker.learn();
    await settle();
    expect(status()).toBe(CHECKING);
  });

  it("leave a page's result alone during another learning", async () => {
    const started = await ready();
    void validate();
    await answer(started, 0, checked(both(started.page)));
    const [worker] = started.workers;
    if (worker === undefined) throw new Error("No worker.");
    worker.slow.add(resolve("docs"));
    changeFolders({ removed: [folder("docs")] });
    changeFolders({ added: [folder("docs")] });
    await settle();
    worker.step(240, 1_200);
    expect(status()).toBe(TWO_FLAGS);
  });

  it("are for the pages of that folder only, and Markdown only", async () => {
    const { worker } = await learningDocs();
    worker.step(240, 1_200);
    showPages(guide("elsewhere/guide.md"));
    expect(status()).toBeUndefined();
    showPages(guide("docs/notes.txt"));
    expect(status()).toBeUndefined();
    showPages(guide("docs/other.mdx"));
    expect(status()).toBe(COUNTING);
  });

  it("go when the folder is removed", async () => {
    const { worker } = await learningDocs();
    worker.step(240, 1_200);
    changeFolders({ removed: [state.folders?.[0] ?? folder("docs")] });
    expect(status()).toBeUndefined();
  });

  it.each([
    ["it fails", 0],
    ["Tulis stops", 2],
  ])("go when %s", async (_name, crashes) => {
    const { workers, worker } = await learningDocs();
    worker.step(240, 1_200);
    expect(status()).toBe(COUNTING);
    if (crashes === 0) {
      const outcome = { kind: "failed", problem: "no-git" };
      const [request] = worker.held;
      const reply = { ...outcome, errorName: undefined };
      worker.emit("message", {
        kind: "index-reply",
        id: request?.id,
        outcome: reply,
      });
    }
    for (let number = 0; number < crashes; number += 1) {
      workers.at(-1)?.emit("exit", 1);
    }
    await settle();
    expect(workers).toHaveLength(crashes === 0 ? 1 : 2);
    expect(status()).toBeUndefined();
  });

  it("start over with the worker that takes over after a crash", async () => {
    const { workers, worker } = await learningDocs();
    worker.step(240, 1_200);
    worker.emit("exit", 1);
    workers[1]?.step(0, 1_200);
    expect(status()).toBe("Tulis: learning your house style (0 / 1,200 docs)");
    // The lost worker has nothing more to say.
    worker.step(300, 1_200);
    expect(status()).toBe("Tulis: learning your house style (0 / 1,200 docs)");
    workers[1]?.learn();
    await settle();
    expect(status()).toBeUndefined();
  });

  it("are not shown for a folder that waits for another one", async () => {
    state.folders = [folder("docs"), folder("two")];
    slow = ["docs", "two"];
    const page = guide("two/guide.md");
    const { workers } = await ready(page);
    const [worker] = workers;
    const [first] = worker?.held ?? [];
    worker?.emit("message", {
      kind: "index-progress",
      id: first?.id,
      done: 240,
      total: 1_200,
    });
    expect(first?.folder).toBe(resolve("docs"));
    expect(status()).toBeUndefined();
    void validate();
    expect(status()).toBe(LEARNING);
    showPages(guide("docs/guide.md"));
    expect(status()).toBe(COUNTING);
  });

  it("leave the panel with one message for the whole learning", async () => {
    const { worker } = await learningDocs();
    const view = panel();
    view.posted.length = 0;
    const listed = () =>
      view.posted.filter((message) =>
        JSON.stringify(message).includes("house"),
      );
    for (let done = 0; done <= 1_200; done += 100) {
      worker.step(done, 1_200);
      await new Promise((next) => setTimeout(next, 10));
    }
    await new Promise((next) => setTimeout(next, 100));
    expect(listed()).toEqual([
      { kind: "message", text: "Learning your house style..." },
    ]);
    worker.learn();
    await vi.waitFor(() => {
      expect(view.posted.at(-1)).toEqual({
        kind: "message",
        text: "Run Validate first.",
      });
    });
    expect(listed()).toHaveLength(1);
  });
});

describe("the notice after a folder is learned", () => {
  function learnedWith(conventions: number) {
    slow = ["docs", "two"];
    const started = start();
    const answerHeld = () => {
      for (const { id } of started.workers[0]?.held.splice(0) ?? []) {
        const outcome = {
          kind: "indexed",
          docs: 1,
          conventions,
          ms: 1,
          tooFewDocs: undefined,
          shallow: false,
        };
        started.workers[0]?.emit("message", {
          kind: "index-reply",
          id,
          outcome,
        });
      }
    };
    return { ...started, answerHeld };
  }

  it("is given once for each folder, and names neither", async () => {
    state.folders = [folder("docs"), folder("two")].map(({ name, uri }) => ({
      name,
      uri: RealUri.file(uri.fsPath),
    }));
    const { answerHeld } = learnedWith(1);
    await settle();
    answerHeld();
    await settle();
    expect(messages()).toEqual([
      "Tulis learned 1 convention from 1 doc.",
      "Tulis learned 1 convention from 1 doc.",
    ]);
  });

  it("is not given for a folder removed meanwhile", async () => {
    const { answerHeld } = learnedWith(3);
    await settle();
    changeFolders({ removed: [state.folders?.[0] ?? folder("docs")] });
    answerHeld();
    await settle();
    expect(messages()).toEqual([]);
  });
});

describe("the time a check may take", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  const LIMIT = 120_000;

  it("does not run while another folder is being learned", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    state.folders = [folder("docs"), folder("two")];
    slow = ["two"];
    const started = await ready();
    void validate();
    await settle();
    await vi.advanceTimersByTimeAsync(LIMIT + 60_000);
    expect(informationMessages).toEqual([]);
    started.workers[0]?.learn();
    await settle();
    await vi.advanceTimersByTimeAsync(LIMIT - 1_000);
    expect(informationMessages).toEqual([]);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(informationMessages.map(({ message }) => message)).toEqual([
      "Not checked: this took too long. Try again.",
    ]);
  });
});
