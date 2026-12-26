import { EventEmitter } from "node:events";
import { resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Uri } from "vscode";
import type { EngineWorker } from "./engine-host.js";
import { activate, type StartContext } from "./extension.js";
import { parseToPanel } from "./panel/panel-messages.js";
import { makeFlag } from "./test-support/flags.js";
import {
  createMemento,
  appliedEdits,
  changeExtensions,
  changeFolders,
  changeSettings,
  channels,
  closePage,
  CodeAction,
  CodeActionKind,
  createWebviewView,
  focusEditor,
  moveCursor,
  previews,
  decorationTypes,
  diagnosticCollections,
  editPage,
  errorMessages,
  executed,
  extensionListenerCount,
  folderReads,
  grantTrust,
  Hover,
  informationMessages,
  lookups,
  openPage,
  pageListenerCount,
  Position,
  providers,
  Range,
  registered,
  reset,
  serializers,
  showPages,
  shownDocuments,
  state,
  statusBarItems,
  webviewPanels,
  webviewProviders,
  window,
  workspace,
  type Disposable,
  type FakeDocument,
  type FakeFolder,
  type FakeWebviewView,
  type WebviewViewRecord,
} from "./test-support/vscode.js";
import { EXAMPLE_FROM_MAIN_MESSAGE } from "./validate-text.js";
import type { CountEvent } from "./worker/count-messages.js";
import {
  parseRequest,
  type EvidenceExample,
  type PageFlag,
  type WorkerSetup,
} from "./worker/messages.js";
import type {
  TeamReply,
  TeamRequest,
  TermGroup,
  WordPair,
} from "./worker/team-messages.js";

/** When set, every save is rejected with it. */
const saves = vi.hoisted((): { error: Error | undefined } => ({
  error: undefined,
}));

vi.mock("./engine-host.js", async (importOriginal) => {
  const original = await importOriginal<typeof import("./engine-host.js")>();
  const createEngineHost: typeof original.createEngineHost = (options) => {
    const host = original.createEngineHost(options);
    const { error } = saves;
    if (error === undefined) return host;
    const reject = () => Promise.reject(error);
    return { ...host, dismiss: reject, answerPair: reject };
  };
  return { ...original, createEngineHost };
});

/** Flags "login" wherever a page holds it, with a fix. */
function loginFlags(text: string): PageFlag[] {
  return text.split("\n").flatMap((line, row) => {
    const character = line.indexOf("login");
    if (character < 0) return [];
    const start = { line: row, character };
    const end = { line: row, character: character + 5 };
    const edit = { start, end, before: "login", after: "log in" };
    const title = 'Tulis: change to "log in"';
    const fix = {
      kind: "edits",
      title,
      edits: [edit],
      order: 2,
      check: "term.login.verb",
    } as const;
    return [makeFlag({ start, end, fix })];
  });
}

/** A doc on the main branch, and the line of it that is an example. */
const DOC = "# Guide\n\nPlease log in.\n";
const EXAMPLE: EvidenceExample = {
  file: "docs/guide.md",
  blob: "a".repeat(40),
  line: 2,
  name: "guide.md",
  folder: "docs",
  text: "Please log in.",
};

function teamReply(request: TeamRequest): TeamReply {
  const { id } = request;
  if (request.kind === "branches") {
    const outcome = { kind: "branches", names: FakeWorker.branches } as const;
    return { kind: "branches-reply", id, outcome };
  }
  if (request.kind === "choose-branch") {
    const outcome = { kind: "saved" } as const;
    return { kind: "choose-branch-reply", id, outcome };
  }
  if (FakeWorker.failure !== undefined && request.kind !== "pairs") {
    const outcome =
      FakeWorker.failure === "refused"
        ? ({ kind: "refused" } as const)
        : ({
            kind: "failed",
            problem: FakeWorker.failure,
            // Only the unnamed problem comes with one.
            errorName: FakeWorker.failure === "other" ? "TypeError" : undefined,
          } as const);
    return request.kind === "dismiss"
      ? { kind: "dismiss-reply", id, outcome }
      : { kind: "answer-reply", id, outcome };
  }
  if (request.kind === "terms") {
    const outcome = { kind: "terms", groups: FakeWorker.terms } as const;
    return { kind: "terms-reply", id, outcome };
  }
  if (request.kind === "choose-term") {
    const outcome = { kind: "saved" } as const;
    return { kind: "choose-term-reply", id, outcome };
  }
  if (request.kind === "dismiss") {
    const outcome = { kind: "saved", total: 1, hiddenFrom: 5 } as const;
    return { kind: "dismiss-reply", id, outcome };
  }
  if (request.kind === "answer") {
    const outcome = { kind: "saved", switchedOff: [] } as const;
    return { kind: "answer-reply", id, outcome };
  }
  const pairs = FakeWorker.pairs(request.folder);
  const onPage = request.page === undefined ? [] : pairs.map((_, at) => at);
  const outcome = { kind: "found", pairs, onPage } as const;
  return { kind: "pairs-reply", id, outcome };
}

/** Answers each request, unless told to stay quiet. */
class FakeWorker extends EventEmitter {
  /** The word groups this worker lists. */
  static terms: TermGroup[] = [];
  readonly folders: string[] = [];
  /** For each check, whether it was to be counted. */
  readonly checks: boolean[] = [];
  /** For each check, whether the whole page was asked for. */
  readonly wholes: boolean[] = [];
  /** The requests about evidence, in order. */
  readonly asked: ("evidence" | "example")[] = [];
  /** What was given to count, in order. */
  readonly counts: CountEvent[] = [];
  /** What was asked for, in order. */
  readonly kinds: string[] = [];
  /** The requests about what the writer decides, in order. */
  readonly team: TeamRequest[] = [];
  /** The conventions a learning finds. */
  static conventions = 0;
  /** What a learning adds to the count of docs. */
  static found: {
    tooFewDocs: { found: number; needed: number } | undefined;
    shallow: boolean;
  } = { tooFewDocs: undefined, shallow: false };
  /** The branches this worker lists. */
  static branches: string[] = [];
  /** The word pairs this worker finds in each folder. */
  static pairs: (folder: string) => readonly WordPair[] = () => [];
  /** When set, what every save answers with. */
  static failure: "other" | "team-file" | "refused" | undefined;
  terminated = false;
  quiet = false;
  /** When true, every worker crashes on being asked for evidence. */
  static crashing = false;

  postMessage(message: unknown): void {
    const request = parseRequest(message);
    if (request === undefined) throw new Error("Not a request.");
    this.kinds.push(request.kind);
    if (request.kind === "check") {
      this.checks.push(request.count);
      this.wholes.push(request.whole);
      const flags = loginFlags(request.text);
      setImmediate(() => {
        this.emit("message", {
          kind: "check-reply",
          id: request.id,
          outcome: { kind: "checked", lines: "all", flags, notes: [] },
        });
      });
      return;
    }
    if (request.kind === "evidence") {
      this.asked.push(request.kind);
      if (FakeWorker.crashing) {
        setImmediate(() => this.emit("exit", 1));
        return;
      }
      setImmediate(() => {
        this.emit("message", {
          kind: "evidence-reply",
          id: request.id,
          outcome: { kind: "found", examples: [EXAMPLE] },
        });
      });
      return;
    }
    if (request.kind === "example") {
      this.asked.push(request.kind);
      setImmediate(() => {
        this.emit("message", {
          kind: "example-reply",
          id: request.id,
          outcome: { kind: "read", text: DOC, ownCopy: undefined },
        });
      });
      return;
    }
    if (request.kind === "count") {
      this.counts.push(request.event);
      setImmediate(() => {
        this.emit("message", { kind: "count-reply", id: request.id });
      });
      return;
    }
    if (request.kind === "clear") {
      const outcome = { kind: "cleared", had: true } as const;
      setImmediate(() => {
        this.emit("message", {
          kind: "clear-reply",
          id: request.id,
          outcome,
        });
      });
      return;
    }
    if (request.kind === "report") {
      setImmediate(() => {
        this.emit("message", {
          kind: "report-reply",
          id: request.id,
          outcome: { kind: "report", blocks: [] },
        });
      });
      return;
    }
    if (request.kind !== "index") {
      this.team.push(request);
      setImmediate(() => {
        this.emit("message", teamReply(request));
      });
      return;
    }
    this.folders.push(request.folder);
    if (this.quiet) return;
    setImmediate(() => {
      this.emit("message", {
        kind: "index-reply",
        id: request.id,
        outcome: {
          kind: "indexed",
          docs: 3,
          conventions: FakeWorker.conventions,
          ms: 500,
          ...FakeWorker.found,
        },
      });
    });
  }

  terminate(): Promise<number> {
    this.terminated = true;
    return Promise.resolve(0);
  }
}

interface Started {
  readonly subscriptions: Disposable[];
  readonly read: string[];
  readonly workers: FakeWorker[];
  readonly setups: WorkerSetup[];
  readonly dispose: () => void;
}

// The real type, which the stand-in stands for while the tests run.
const EXTENSION_URI = Uri.file(resolve("installed/tulis"));

/** What the test under way has started. */
const started: Disposable[][] = [];

// Else a learning that ends late would act on the pages of the next test.
afterEach(() => {
  for (const subscriptions of started.splice(0)) {
    for (const subscription of subscriptions.splice(0)) subscription.dispose();
  }
});

/** A context that notes which of its parts were read, and fake workers. */
function start(
  packageJSON: unknown = { version: "1.2.3" },
  workspaceState = createMemento(),
): Started {
  const subscriptions: Disposable[] = [];
  const read: string[] = [];
  const workers: FakeWorker[] = [];
  const setups: WorkerSetup[] = [];
  started.push(subscriptions);
  const context: StartContext = {
    subscriptions,
    extension: { packageJSON },
    extensionUri: EXTENSION_URI,
    workspaceState,
  };
  activate(
    new Proxy(context, {
      get(target, key, receiver): unknown {
        read.push(String(key));
        return Reflect.get(target, key, receiver);
      },
    }),
    (setup): EngineWorker => {
      setups.push(setup);
      const worker = new FakeWorker();
      workers.push(worker);
      return worker;
    },
  );
  return {
    subscriptions,
    read,
    workers,
    setups,
    dispose: () => {
      for (const subscription of subscriptions) subscription.dispose();
    },
  };
}

/** Lets everything that is already waiting run. */
async function settle(): Promise<void> {
  for (let turn = 0; turn < 3; turn += 1) {
    await new Promise((done) => setImmediate(done));
  }
}

function folder(name: string): FakeFolder {
  return { name, uri: { scheme: "file", fsPath: resolve(name) } };
}

function lines(): string[] {
  return channels[0]?.levels.slice(1) ?? [];
}

const GIT = resolve("git");
const LEARNED = "info: docs: learned from 3 docs in 0.5 s.";

beforeEach(() => {
  reset();
  FakeWorker.pairs = () => [];
  FakeWorker.failure = undefined;
  FakeWorker.conventions = 0;
  FakeWorker.found = { tooFewDocs: undefined, shallow: false };
  saves.error = undefined;
  // Listed, but with no path to give. Without one Tulis waits for it.
  state.extension = {
    isActive: true,
    exports: undefined,
    activate: () => Promise.resolve(undefined),
  };
});

describe("activate", () => {
  it("makes one log channel and writes one line with the version", () => {
    start();
    expect(channels).toHaveLength(1);
    expect(channels[0]).toMatchObject({
      name: "Tulis",
      options: { log: true },
      lines: ["Tulis 1.2.3 started"],
      shown: 0,
    });
  });

  it("registers its commands, one of which shows the log", () => {
    start();
    expect(registered.map((command) => command.id)).toEqual([
      "tulis.showLog",
      "tulis.validate",
      "tulis.nextDrift",
      "tulis.previousDrift",
      "tulis.showFlags",
      "tulis.reviewAllFixes",
      "tulis.chooseTerm",
      "tulis.rebuildIndex",
      "tulis.clearCache",
      "tulis.openReport",
      "tulis.showEvidence",
      "tulis.recheckAfterFix",
    ]);
    registered[0]?.run();
    expect(channels[0]?.shown).toBe(1);
    expect(channels).toHaveLength(1);
  });

  it("hands everything it creates to VS Code to dispose", () => {
    const { dispose } = start();
    dispose();
    expect(channels.map((channel) => channel.disposed)).toEqual([true]);
    expect(registered.every((command) => command.disposed)).toBe(true);
    expect(webviewProviders.map(({ disposed }) => disposed)).toEqual([true]);
  });

  it("registers the flag panel", () => {
    start();
    expect(webviewProviders.map(({ id }) => id)).toEqual(["tulis.flags"]);
  });

  it("reads only the subscriptions, the manifest and its own place", () => {
    const { read } = start();
    expect([...new Set(read)].sort()).toEqual([
      "extension",
      "extensionUri",
      "subscriptions",
      "workspaceState",
    ]);
  });

  it.each(["0.0.0", "1.2.3-beta.1+build.5"])("shows version %s", (version) => {
    start({ version });
    expect(channels[0]?.lines).toEqual([`Tulis ${version} started`]);
  });

  it.each([
    ["no manifest", null],
    ["a manifest that is text", "1.2.3"],
    ["no version", {}],
    ["a number", { version: 2 }],
    ["an object", { version: { major: 1 } }],
    ["empty text", { version: "" }],
    ["two lines", { version: "1.0.0\nTulis stopped" }],
    ["very long text", { version: "1".repeat(100_000) }],
  ])("still starts with %s", (_name, manifest) => {
    start(manifest);
    expect(channels[0]?.lines).toEqual(["Tulis (unknown version) started"]);
    expect(registered).toHaveLength(12);
  });
});

describe("loading the extension", () => {
  it("touches nothing until VS Code activates it", async () => {
    vi.resetModules();
    const vscode = await import("./test-support/vscode.js");
    await import("./extension.js");
    expect(vscode.lookups).toEqual([]);
    expect(vscode.folderReads).toEqual([]);
    expect(vscode.channels).toEqual([]);
    // The control: this is the stand-in that the fresh copy uses.
    const fresh = await import("vscode");
    fresh.extensions.getExtension("vscode.git");
    expect(vscode.lookups).toEqual(["vscode.git"]);
  });
});

describe("in an untrusted folder", () => {
  beforeEach(() => {
    state.trusted = false;
    state.folders = [folder("docs")];
  });

  it("starts no worker and touches neither folders nor git", async () => {
    const { workers } = start();
    changeFolders({ added: [folder("more")] });
    await settle();
    expect(workers).toEqual([]);
    expect(folderReads).toEqual([]);
    expect(lookups).toEqual([]);
    expect(extensionListenerCount()).toBe(0);
    expect(statusBarItems).toHaveLength(1);
    expect(lines()).toEqual(["info: Paused until you trust this folder."]);
  });

  it("starts once when trust is given, however often", async () => {
    const { workers } = start();
    grantTrust();
    grantTrust();
    await settle();
    expect(workers).toHaveLength(1);
    expect(workers[0]?.folders).toEqual([resolve("docs")]);
    expect(lookups).toEqual(["vscode.git"]);
    expect(statusBarItems[0]?.disposed).toBe(true);
    expect(lines().slice(1)).toEqual([LEARNED]);
  });

  it("waits for the git extension that trust turns on", async () => {
    state.extension = undefined;
    const { setups } = start();
    grantTrust();
    await settle();
    expect(setups).toEqual([]);
    state.extension = {
      isActive: true,
      exports: { getAPI: () => ({ git: { path: GIT } }) },
      activate: () => Promise.resolve(undefined),
    };
    changeExtensions();
    await settle();
    expect(setups).toEqual([{ gitPath: GIT }]);
    expect(extensionListenerCount()).toBe(0);
  });

  it("starts nothing when disposed before trust is given", async () => {
    const { workers, dispose } = start();
    dispose();
    grantTrust();
    await settle();
    expect(workers).toEqual([]);
    expect(lookups).toEqual([]);
  });
});

describe("in a trusted folder", () => {
  beforeEach(() => {
    state.folders = [folder("docs")];
  });

  it("returns before it indexes, then logs the result", async () => {
    const { workers } = start();
    expect(workers).toEqual([]);
    await settle();
    expect(statusBarItems).toEqual([]);
    expect(lines()).toEqual([LEARNED]);
  });

  it("hands the worker VS Code's git program", async () => {
    state.extension = {
      isActive: true,
      exports: { getAPI: () => ({ git: { path: GIT } }) },
      activate: () => Promise.resolve(undefined),
    };
    const { setups } = start();
    await settle();
    expect(setups).toEqual([{ gitPath: GIT }]);
  });

  it("indexes without a git program from VS Code", async () => {
    const { setups } = start();
    await settle();
    expect(setups).toEqual([{ gitPath: undefined }]);
  });

  it("uses one worker for every folder, and ones added later", async () => {
    state.folders = [folder("docs"), folder("two")];
    const { workers } = start();
    await settle();
    changeFolders({ added: [folder("three")] });
    await settle();
    expect(workers).toHaveLength(1);
    expect(workers[0]?.folders).toEqual(
      ["docs", "two", "three"].map((name) => resolve(name)),
    );
  });

  it("starts no worker with no folders", async () => {
    state.folders = undefined;
    const { workers } = start();
    await settle();
    expect(workers).toEqual([]);
  });

  it("terminates the worker when disposed", async () => {
    const { workers, dispose } = start();
    await settle();
    dispose();
    expect(workers[0]?.terminated).toBe(true);
  });

  it("terminates the worker when disposed during a request", async () => {
    const { workers, dispose } = start();
    await settle();
    const worker = workers[0];
    if (worker === undefined) throw new Error("No worker.");
    worker.quiet = true;
    changeFolders({ added: [folder("slow")] });
    await settle();
    dispose();
    await settle();
    expect(worker.terminated).toBe(true);
    expect(lines()).toEqual([LEARNED]);
  });

  it("starts nothing if disposed while git is being asked", async () => {
    const activation = vi.fn(() => Promise.resolve(undefined));
    state.extension = {
      isActive: false,
      exports: undefined,
      activate: activation,
    };
    const { workers, dispose } = start();
    dispose();
    await settle();
    expect(activation).toHaveBeenCalledOnce();
    expect(workers).toEqual([]);
    expect(lines()).toEqual([]);
  });
});

describe("while the git extension is being asked", () => {
  let answer: (exported: unknown) => void;

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    state.folders = [folder("docs")];
    const activation = new Promise<unknown>((done) => {
      answer = done;
    });
    state.extension = {
      isActive: false,
      exports: undefined,
      activate: () => activation,
    };
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  const answered = { getAPI: () => ({ git: { path: GIT } }) };

  it("starts without its path after 5 seconds, and only once", async () => {
    const { workers, setups } = start();
    await vi.advanceTimersByTimeAsync(4999);
    expect(workers).toEqual([]);
    await vi.advanceTimersByTimeAsync(1);
    await settle();
    expect(setups).toEqual([{ gitPath: undefined }]);
    answer(answered);
    await settle();
    expect(setups).toHaveLength(1);
    expect(workers[0]?.folders).toEqual([resolve("docs")]);
    expect(lines()).toEqual([LEARNED]);
  });

  it("stops waiting for the git extension when closed", async () => {
    state.extension = undefined;
    const { workers, dispose } = start();
    expect(extensionListenerCount()).toBe(1);
    dispose();
    await settle();
    expect(extensionListenerCount()).toBe(0);
    expect(vi.getTimerCount()).toBe(0);
    expect(workers).toEqual([]);
  });

  it("starts nothing if closed before the time is up", async () => {
    const { workers, dispose } = start();
    await vi.advanceTimersByTimeAsync(1000);
    dispose();
    await vi.advanceTimersByTimeAsync(10_000);
    await settle();
    expect(workers).toEqual([]);
    expect(lines()).toEqual([]);
  });

  it("indexes a folder added meanwhile once", async () => {
    const { workers } = start();
    changeFolders({ added: [folder("more")] });
    await settle();
    expect(workers).toEqual([]);
    answer(answered);
    await settle();
    expect(workers).toHaveLength(1);
    expect(workers[0]?.folders).toEqual([resolve("docs"), resolve("more")]);
    expect(lines()).toEqual([LEARNED, LEARNED.replace("docs:", "more:")]);
  });
});

describe("when the worker crashes", () => {
  beforeEach(() => {
    state.folders = [folder("docs")];
  });

  async function crash(started: Started, times: number): Promise<void> {
    await settle();
    for (let number = 0; number < times; number += 1) {
      started.workers[number]?.emit("error", new Error("text from a repo"));
    }
    await settle();
  }

  it("logs the first crash and starts another", async () => {
    const started = start();
    await crash(started, 1);
    expect(started.workers).toHaveLength(2);
    expect(lines()).toEqual([
      LEARNED,
      "warn: The background worker stopped. Starting it again.",
    ]);
    expect(errorMessages).toEqual([]);
  });

  it("tells the writer about the second crash", async () => {
    const started = start();
    await crash(started, 2);
    expect(lines().slice(2)).toEqual([
      "error: The background worker stopped again. Tulis is off until you reload the window.",
    ]);
    expect(errorMessages).toEqual([
      {
        message: "Tulis stopped working. Reload the window to start it again.",
        buttons: ["Show Log"],
      },
    ]);
    expect(channels[0]?.shown).toBe(0);
  });

  it("shows the log when the button is pressed", async () => {
    state.answer = "Show Log";
    await crash(start(), 2);
    expect(channels[0]?.shown).toBe(1);
  });

  it("reports both crashes when no worker can be started", async () => {
    let attempts = 0;
    activate(
      {
        subscriptions: [],
        extension: { packageJSON: {} },
        extensionUri: EXTENSION_URI,
        workspaceState: createMemento(),
      },
      (): EngineWorker => {
        attempts += 1;
        throw new Error("text from a repo");
      },
    );
    await settle();
    expect(attempts).toBe(2);
    expect(lines()).toEqual([
      "warn: The background worker stopped. Starting it again.",
      "error: The background worker stopped again. Tulis is off until you reload the window.",
    ]);
    expect(errorMessages).toHaveLength(1);
  });
});

/** The registered providers, as far as the stand-in's pages reach. */
interface FakeHoverProvider {
  provideHover(page: FakeDocument, at: Position, token: unknown): unknown;
}

interface FakeActionProvider {
  provideCodeActions(
    page: FakeDocument,
    range: Range,
    context: { readonly only: CodeActionKind | undefined },
    token: unknown,
  ): unknown;
}

function isHoverProvider(value: unknown): value is FakeHoverProvider {
  return typeof value === "object" && value !== null && "provideHover" in value;
}

function isActionProvider(value: unknown): value is FakeActionProvider {
  return (
    typeof value === "object" && value !== null && "provideCodeActions" in value
  );
}

function hoverAt(page: FakeDocument, at: Position): string[] {
  const provider = providers.find(({ kind }) => kind === "hover")?.provider;
  if (!isHoverProvider(provider)) throw new Error("No hover provider.");
  const hover = provider.provideHover(page, at, undefined);
  return hover instanceof Hover ? hover.contents.map(({ value }) => value) : [];
}

function actionsAt(page: FakeDocument, range: Range): CodeAction[] {
  const provider = providers.find(
    ({ kind }) => kind === "code actions",
  )?.provider;
  if (!isActionProvider(provider)) throw new Error("No action provider.");
  const found = provider.provideCodeActions(
    page,
    range,
    { only: undefined },
    undefined,
  );
  if (!Array.isArray(found)) throw new Error("Not a list.");
  const list: unknown[] = found;
  return list.filter((item) => item instanceof CodeAction);
}

function run(id: string, ...args: unknown[]): unknown {
  const command = registered.find((found) => found.id === id);
  if (command === undefined) throw new Error("No such command.");
  return command.run(...args);
}

const TEXT = "Intro.\nPlease login now.\n";
const ON_LOGIN = new Position(1, 9);
const AT_LOGIN = new Range(1, 9, 1, 9);

describe("flags, from Validate to the fix", () => {
  beforeEach(() => {
    state.folders = [folder("docs")];
  });

  it("shows, fixes, re-checks and moves between flags", async () => {
    const { workers } = start();
    const page = openPage(TEXT, "docs/page.md");
    const [editor] = showPages(page);
    await run("tulis.validate");
    expect(hoverAt(page, ON_LOGIN)).toEqual([
      expect.stringContaining("Wording"),
    ]);

    const [action] = actionsAt(page, AT_LOGIN);
    expect(action?.title).toBe('Tulis: change to "log in"');
    const changes = action?.edit?.replacements ?? [];
    editPage(
      page,
      changes.map(({ range, newText }) => ({ range, text: newText })),
    );
    expect(page.getText()).toBe("Intro.\nPlease log in now.\n");
    const command = action?.command;
    const args: unknown[] = command?.arguments ?? [];
    await run(command?.command ?? "", ...args);
    expect(workers[0]?.checks).toEqual([true, false]);
    expect(hoverAt(page, ON_LOGIN)).toEqual([]);

    // VS Code gives 1 as the reason for an undo.
    editPage(page, [{ range: new Range(1, 7, 1, 13), text: "login" }], 1);
    await vi.waitFor(() => {
      expect(hoverAt(page, ON_LOGIN)).toHaveLength(1);
    });
    expect(workers[0]?.checks).toEqual([true, false, false]);

    await run("tulis.nextDrift");
    expect(editor?.selection.active).toEqual(new Position(1, 7));
    await run("tulis.previousDrift");
    expect(editor?.selection.active).toEqual(new Position(1, 7));
    expect(executed.map(({ id }) => id)).toEqual([
      "editor.action.showHover",
      "editor.action.showHover",
    ]);
  });

  it("goes forward with Next and back with Previous", async () => {
    start();
    const page = openPage("login\nlogin\nlogin\n", "docs/page.md");
    const [editor] = showPages(page);
    await run("tulis.validate");
    await run("tulis.nextDrift");
    expect(editor?.selection.active).toEqual(new Position(1, 0));
    await run("tulis.previousDrift");
    expect(editor?.selection.active).toEqual(new Position(0, 0));
    await run("tulis.previousDrift");
    expect(editor?.selection.active).toEqual(new Position(2, 0));
  });

  it("serves Markdown and MDX files, and says what the fixes are", () => {
    start();
    const files = [
      { language: "markdown", scheme: "file" },
      { language: "mdx", scheme: "file" },
    ];
    expect(
      providers.map(({ kind, selector, metadata }) => ({
        kind,
        selector,
        metadata,
      })),
    ).toEqual([
      { kind: "hover", selector: files, metadata: undefined },
      {
        kind: "code actions",
        selector: files,
        metadata: { providedCodeActionKinds: [CodeActionKind.QuickFix] },
      },
    ]);
  });

  it("disposes the providers with the rest", () => {
    const { dispose } = start();
    dispose();
    expect(providers.map(({ disposed }) => disposed)).toEqual([true, true]);
  });

  it.each([
    ["nothing", undefined],
    ["null", null],
    ["a number", 7],
    ["an object", { toString: () => "x" }],
    ["a list", []],
    ["empty text", ""],
    ["the address of no open page", "file:///nowhere.md"],
  ])("re-checks nothing when given %s", async (_name, argument) => {
    const { workers } = start();
    showPages(openPage(TEXT, "docs/page.md"));
    await run("tulis.validate");
    await expect(run("tulis.recheckAfterFix", argument)).resolves.toBe(
      undefined,
    );
    expect(workers[0]?.checks).toEqual([true]);
    expect(informationMessages).toEqual([]);
  });

  it("re-checks no page that is outside every folder", async () => {
    const { workers } = start();
    const page = openPage(TEXT, "elsewhere/page.md");
    showPages(page);
    await run("tulis.validate");
    const said = informationMessages.length;
    await expect(
      run("tulis.recheckAfterFix", page.uri.toString()),
    ).resolves.toBe(undefined);
    expect(workers.flatMap(({ checks }) => checks)).toEqual([]);
    expect(informationMessages).toHaveLength(said);
  });

  it("re-checks no page whose folder was closed after its check", async () => {
    const { workers } = start();
    const page = openPage(TEXT, "docs/page.md");
    showPages(page);
    await run("tulis.validate");
    changeFolders({ removed: [folder("docs")], added: [folder("other")] });
    state.folders = [folder("other")];
    await expect(
      run("tulis.recheckAfterFix", page.uri.toString()),
    ).resolves.toBe(undefined);
    expect(workers.flatMap(({ checks }) => checks)).toEqual([true]);
    expect(informationMessages).toEqual([]);
  });

  it("re-checks only a page that is still open", async () => {
    const { workers } = start();
    const page = openPage(TEXT, "docs/page.md");
    showPages(page);
    await run("tulis.validate");
    // The uri itself is not its address.
    await run("tulis.recheckAfterFix", page.uri);
    expect(workers[0]?.checks).toEqual([true]);
    await run("tulis.recheckAfterFix", page.uri.toString());
    expect(workers[0]?.checks).toEqual([true, false]);
    closePage(page);
    await run("tulis.recheckAfterFix", page.uri.toString());
    expect(workers[0]?.checks).toEqual([true, false]);
  });

  it("starts afresh after it was closed", async () => {
    const first = start();
    const page = openPage(TEXT, "docs/page.md");
    showPages(page);
    await run("tulis.validate");
    first.dispose();
    for (const list of [registered, providers]) {
      expect(list.every(({ disposed }) => disposed)).toBe(true);
      // Only what the second start registers is looked up below.
      list.length = 0;
    }

    const second = start();
    expect(hoverAt(page, ON_LOGIN)).toEqual([]);
    await run("tulis.validate");
    expect(hoverAt(page, ON_LOGIN)).toHaveLength(1);
    expect(actionsAt(page, AT_LOGIN)).toHaveLength(1);
    await run("tulis.recheckAfterFix", page.uri.toString());
    expect(first.workers.flatMap(({ checks }) => checks)).toEqual([true]);
    expect(second.workers.flatMap(({ checks }) => checks)).toEqual([
      true,
      false,
    ]);
    second.dispose();
    for (const list of [
      registered,
      providers,
      statusBarItems,
      decorationTypes,
      channels,
    ]) {
      expect(list.every(({ disposed }) => disposed)).toBe(true);
    }
    expect(pageListenerCount()).toBe(0);
    await vi.waitFor(() => {
      const workers = [...first.workers, ...second.workers];
      expect(workers.map(({ terminated }) => terminated)).toEqual([true, true]);
    });
  });

  it("holds every new entry point back until the folder is trusted", async () => {
    state.trusted = false;
    const { workers } = start();
    const page = openPage(TEXT, "docs/page.md");
    const [editor] = showPages(page);
    await run("tulis.recheckAfterFix", page.uri.toString());
    expect(informationMessages).toEqual([]);
    await run("tulis.nextDrift");
    await run("tulis.previousDrift");
    const paused = "Tulis is paused until you trust this folder.";
    expect(informationMessages.map(({ message }) => message)).toEqual([
      paused,
      paused,
    ]);
    expect(providers).toEqual([]);
    expect(executed).toEqual([]);
    expect(editor?.reveals).toEqual([]);
    expect(workers).toEqual([]);

    grantTrust();
    expect(providers).toHaveLength(2);
    await run("tulis.nextDrift");
    expect(informationMessages.at(-1)?.message).toBe("Run Validate first.");
  });
});

interface FakeViewProvider {
  resolveWebviewView(
    view: FakeWebviewView,
    context: unknown,
    token: unknown,
  ): unknown;
}

function isViewProvider(value: unknown): value is FakeViewProvider {
  return (
    typeof value === "object" && value !== null && "resolveWebviewView" in value
  );
}

/** Opens the flag panel, as VS Code does, and lets its page say it loaded. */
function openPanel(): WebviewViewRecord {
  const provider = webviewProviders.at(-1)?.provider;
  if (!isViewProvider(provider)) throw new Error("No view provider.");
  const record = createWebviewView();
  provider.resolveWebviewView(record.view, {}, {});
  record.receive({ kind: "ready" });
  return record;
}

const PAUSED = {
  kind: "message",
  text: "Tulis is paused until you trust this folder.",
};

describe("the flag panel", () => {
  beforeEach(() => {
    state.folders = [folder("docs")];
  });

  /** The last message about the list, without the open flag's evidence. */
  const lastListed = (record: WebviewViewRecord) =>
    record.posted.findLast(
      (message) => parseToPanel(message)?.kind !== "evidence",
    );

  async function newest(record: WebviewViewRecord, expected: object) {
    await vi.waitFor(() => {
      expect(lastListed(record)).toMatchObject(expected);
    });
  }

  const listing = (...places: string[]) => ({
    kind: "flags",
    flags: places.map((about) => ({ about })),
  });

  it("only says Tulis is paused before the folder is trusted", async () => {
    state.trusted = false;
    const { workers } = start();
    const page = openPage(TEXT, "docs/page.md");
    const [editor] = showPages(page);
    if (editor === undefined) throw new Error("No editor.");
    const record = openPanel();
    record.receive({ kind: "go", list: 1, index: 0 });
    record.receive({ kind: "dismiss", list: 1, index: 0 });
    record.receive({ kind: "answer", set: 1, pair: 0, answer: "yes" });
    moveCursor(editor, 1, 8);
    // Longer than the panel waits before it shows a change.
    await new Promise((done) => setTimeout(done, 80));
    expect(record.posted).toEqual([PAUSED]);
    expect(record.view.badge).toBeUndefined();
    expect(shownDocuments).toEqual([]);
    expect(executed).toEqual([]);
    expect(folderReads).toEqual([]);
    expect(lookups).toEqual([]);
    expect(workers).toEqual([]);

    grantTrust();
    await newest(record, { kind: "message", text: "Run Validate first." });
  });

  it("is opened by Show Flags, also before trust", async () => {
    state.trusted = false;
    const { workers } = start();
    const shown = run("tulis.showFlags");
    const record = openPanel();
    await expect(shown).resolves.toBe(true);
    await settle();
    expect(record.posted).toEqual([PAUSED]);
    expect(executed).toEqual([{ id: "tulis.flags.focus", args: [] }]);
    expect(folderReads).toEqual([]);
    expect(lookups).toEqual([]);
    expect(workers).toEqual([]);
  });

  it("stops listening when Tulis is closed", () => {
    const { dispose } = start();
    const record = openPanel();
    expect(record.listenerCount()).toBeGreaterThan(0);
    dispose();
    expect(record.listenerCount()).toBe(0);
    expect(pageListenerCount()).toBe(0);
  });

  it("follows a page from Validate to the fix, the undo and the close", async () => {
    start();
    const page = openPage(TEXT, "docs/page.md");
    const [editor] = showPages(page);
    const record = openPanel();
    expect(record.posted).toMatchObject([{ text: "Run Validate first." }]);
    await run("tulis.validate");
    await newest(record, {
      ...listing("Strong · line 2"),
      page: "page.md",
      summary: "1 flag (1 strong)",
    });
    expect(record.view.badge).toEqual({
      value: 1,
      tooltip: "1 flag (1 strong)",
    });

    editPage(page, [{ range: new Range(0, 0, 0, 0), text: "New.\n" }]);
    await newest(record, listing("Strong · line 3"));

    const list = lastListed(record);
    if (typeof list !== "object" || list === null || !("list" in list)) {
      throw new Error("No list.");
    }
    focusEditor(undefined);
    record.receive({ kind: "go", list: list.list, index: 0 });
    await vi.waitFor(() => {
      expect(editor?.selection.active).toEqual(new Position(2, 7));
    });
    expect(window.activeTextEditor).toBe(editor);
    expect(shownDocuments).toEqual([{ document: page, column: 1 }]);

    const [action] = actionsAt(page, new Range(2, 9, 2, 9));
    const changes = action?.edit?.replacements ?? [];
    editPage(
      page,
      changes.map(({ range, newText }) => ({ range, text: newText })),
    );
    const args: unknown[] = action?.command?.arguments ?? [];
    await run(action?.command?.command ?? "", ...args);
    await newest(record, { ...listing(), summary: "No flags on this page" });
    expect(record.view.badge).toBeUndefined();

    // VS Code gives 1 as the reason for an undo.
    editPage(page, [{ range: new Range(2, 7, 2, 13), text: "login" }], 1);
    await newest(record, listing("Strong · line 3"));

    closePage(page);
    showPages();
    await newest(record, {
      kind: "message",
      text: "Open a Markdown or MDX page first, then run Validate.",
    });
    expect(record.view.badge).toBeUndefined();
  });
});

describe("a flag's evidence", () => {
  beforeEach(() => {
    state.folders = [folder("docs")];
    FakeWorker.crashing = false;
  });

  /** A checked page with the panel open and the cursor on its flag. */
  async function onFlag() {
    const { workers, dispose } = start();
    const page = openPage(TEXT, "docs/page.md");
    const [editor] = showPages(page);
    if (editor === undefined) throw new Error("No editor.");
    const record = openPanel();
    await run("tulis.validate");
    moveCursor(editor, 1, 8);
    return { workers, dispose, page, editor, record };
  }

  /** The evidence the panel was sent last. */
  async function evidence(record: WebviewViewRecord, expected: object) {
    await vi.waitFor(() => {
      const last = record.posted
        .map((message) => parseToPanel(message))
        .findLast((message) => message?.kind === "evidence");
      expect(last?.evidence).toMatchObject(expected);
    });
  }

  function listOf(record: WebviewViewRecord): number {
    const last = record.posted
      .map((message) => parseToPanel(message))
      .findLast((message) => message?.kind === "evidence");
    if (last === undefined) throw new Error("No list.");
    return last.list;
  }

  const FOUND = {
    apply: "Apply",
    examples: {
      note: undefined,
      lines: [{ place: "guide.md:3", folder: "docs", text: "Please log in." }],
    },
  };

  it("comes from the worker, opens an example and applies the fix", async () => {
    const { workers, record, page } = await onFlag();
    await evidence(record, FOUND);
    const list = listOf(record);

    record.receive({ kind: "open", list, index: 0, example: 0 });
    await vi.waitFor(() => {
      expect(shownDocuments).toHaveLength(1);
    });
    const [shown] = shownDocuments;
    expect(shown?.document.uri.scheme).toBe("tulis-main");
    expect(shown?.document.getText()).toBe(DOC);

    record.receive({ kind: "apply", list, index: 0 });
    await vi.waitFor(() => {
      expect(executed).toContainEqual({
        id: "tulis.recheckAfterFix",
        args: [page.uri.toString()],
      });
    });
    expect(page.getText()).toBe("Intro.\nPlease log in now.\n");
    await run("tulis.recheckAfterFix", page.uri.toString());
    expect(workers[0]?.checks).toEqual([true, false]);
    expect(appliedEdits).toHaveLength(1);
    expect(workers[0]?.asked).toEqual(["evidence", "example"]);
  });

  it("is what the hover's link answers with", async () => {
    const { record, page } = await onFlag();
    const [hover = ""] = hoverAt(page, ON_LOGIN);
    const query = /\(command:tulis\.showEvidence\?([^)]*)\)/.exec(hover)?.[1];
    if (query === undefined) throw new Error("No link.");
    // As VS Code runs a link: the list's items are the command's arguments.
    const args: unknown = JSON.parse(decodeURIComponent(query));
    if (!Array.isArray(args)) throw new Error("Not a list.");
    const items: unknown[] = args;
    await expect(run("tulis.showEvidence", ...items)).resolves.toMatchObject(
      FOUND,
    );
    await evidence(record, FOUND);
  });

  it("lets go of the docs it opened once Tulis is closed", async () => {
    const register = vi.spyOn(workspace, "registerTextDocumentContentProvider");
    const { dispose, record } = await onFlag();
    await evidence(record, FOUND);
    const list = listOf(record);
    record.receive({ kind: "open", list, index: 0, example: 0 });
    await vi.waitFor(() => {
      expect(shownDocuments).toHaveLength(1);
    });
    const uri = shownDocuments[0]?.document.uri;
    const provider = register.mock.calls[0]?.[1];
    register.mockRestore();
    if (uri === undefined || provider === undefined) throw new Error("None.");
    const give: unknown = Reflect.get(provider, "provideTextDocumentContent");
    if (typeof give !== "function") throw new Error("No text.");
    const text = (): unknown => Reflect.apply(give, provider, [uri]);
    expect(text()).toBe(DOC);
    dispose();
    expect(text()).toBe("");
  });

  it("fails quietly when the worker keeps crashing", async () => {
    FakeWorker.crashing = true;
    const { workers, record } = await onFlag();
    await evidence(record, {
      examples: { note: "Couldn't look for examples.", lines: [] },
    });
    expect(workers).toHaveLength(2);
    expect(informationMessages).toEqual([]);
  });

  it("asks and reads nothing before the folder is trusted", async () => {
    state.trusted = false;
    const { workers } = start();
    const page = openPage(TEXT, "docs/page.md");
    showPages(page);
    const record = openPanel();
    await expect(
      run("tulis.showEvidence", page.uri.toString(), 0),
    ).resolves.toBeUndefined();
    record.receive({ kind: "apply", list: 1, index: 0 });
    record.receive({ kind: "open", list: 1, index: 0, example: 0 });
    await settle();
    expect(record.posted).toEqual([PAUSED]);
    expect(executed).toEqual([]);
    expect(shownDocuments).toEqual([]);
    expect(folderReads).toEqual([]);
    expect(workers).toEqual([]);
    expect(appliedEdits).toEqual([]);
  });

  it("puts no words from a page or the repo in the log or a message", async () => {
    const { record } = await onFlag();
    await evidence(record, FOUND);
    record.receive({
      kind: "open",
      list: listOf(record),
      index: 0,
      example: 0,
    });
    await vi.waitFor(() => {
      expect(informationMessages).toHaveLength(1);
    });
    expect(informationMessages[0]?.message).toBe(EXAMPLE_FROM_MAIN_MESSAGE);
    expect(errorMessages).toEqual([]);
    expect(channels.flatMap(({ lines }) => lines).join("\n")).not.toMatch(
      /login|log in|guide/,
    );
  });
});

describe("the word pairs", () => {
  const CLICK: WordPair = {
    id: "click",
    words: ["click", "select"],
    sentences: undefined,
    edits: 2,
  };
  const PRESS: WordPair = { ...CLICK, id: "press", words: ["press", "tap"] };

  function pairsIn(record: WebviewViewRecord) {
    return record.posted.flatMap((message) => {
      const parsed = parseToPanel(message);
      return parsed?.kind === "pairs" ? [parsed.pairs] : [];
    });
  }

  const listed = (record: WebviewViewRecord) =>
    pairsIn(record)
      .at(-1)
      ?.pairs.map(({ words }) => words);

  beforeEach(() => {
    FakeWorker.pairs = (path) => (path === resolve("site") ? [PRESS] : [CLICK]);
  });

  it.each([
    ["other", ["warn: docs: couldn't save", " (TypeError)"]],
    ["refused", []],
    // The message says all there is to say, and names no log.
    ["team-file", []],
    // Not even the name of an odd error, which could hold any text.
    ["[x](command:y)", ["warn: docs: couldn't save", ""]],
  ] as const)("log a save that failed as %s", async (failure, parts) => {
    if (failure === "[x](command:y)") {
      saves.error = Object.assign(new Error(failure), { name: failure });
    } else {
      FakeWorker.failure = failure;
    }
    state.folders = [folder("docs")];
    start();
    const page = openPage(TEXT, "docs/page.md");
    const [editor] = showPages(page);
    if (editor === undefined) throw new Error("No editor.");
    const record = openPanel();
    await run("tulis.validate");
    moveCursor(editor, 1, 8);
    const evidence = () =>
      record.posted
        .map((message) => parseToPanel(message))
        .findLast((message) => message?.kind === "evidence");
    await vi.waitFor(() => {
      expect(evidence()).toBeDefined();
      expect(listed(record)).toEqual(["click, select"]);
    });
    const open = evidence();
    record.receive({ kind: "dismiss", list: open?.list, index: open?.index });
    record.receive({
      kind: "answer",
      set: pairsIn(record).at(-1)?.set,
      pair: 0,
      answer: "yes",
    });
    await vi.waitFor(() => {
      expect(informationMessages).toHaveLength(2);
    });
    expect(JSON.stringify(informationMessages)).not.toContain("command:");
    const warned = lines().filter((line) => line.startsWith("warn: "));
    expect(warned).toEqual(
      parts.length === 0
        ? []
        : ["a dismissal", "a word pair answer"].map(
            (what) => `${parts[0]} ${what}${parts[1]}.`,
          ),
    );
  });

  it("follow the active page from one folder to another", async () => {
    state.folders = [folder("docs"), folder("site")];
    start();
    showPages(openPage(TEXT, "docs/page.md"));
    const record = openPanel();
    await vi.waitFor(() => {
      expect(listed(record)).toEqual(["click, select"]);
    });
    showPages(openPage(TEXT, "site/page.md"));
    await vi.waitFor(() => {
      expect(listed(record)).toEqual(["press, tap"]);
    });
  });

  it("are looked for again once the folder is learned", async () => {
    let searches = 0;
    FakeWorker.pairs = () => {
      searches += 1;
      return searches === 1 ? [] : [CLICK];
    };
    state.folders = [folder("docs")];
    start();
    const record = openPanel();
    await vi.waitFor(() => {
      expect(listed(record)).toEqual(["click, select"]);
    });
    await settle();
    expect(searches).toBe(2);
  });

  it("stay for a page that is not Markdown while one folder is open", async () => {
    state.folders = [folder("docs")];
    start();
    showPages(openPage("x", "docs/code.ts"));
    const record = openPanel();
    await vi.waitFor(() => {
      expect(listed(record)).toEqual(["click, select"]);
    });
  });

  it("leave when no one folder is meant, and come back", async () => {
    state.folders = [folder("docs"), folder("site")];
    start();
    const page = openPage(TEXT, "docs/page.md");
    showPages(page);
    const record = openPanel();
    await vi.waitFor(() => {
      expect(listed(record)).toEqual(["click, select"]);
    });
    showPages(openPage("x", "docs/code.ts"));
    await vi.waitFor(() => {
      expect(listed(record)).toEqual([]);
    });
    const sent = pairsIn(record).length;
    showPages(openPage("x", "site/code.ts"));
    // Longer than the panel waits before it shows a change.
    await new Promise((done) => setTimeout(done, 80));
    expect(pairsIn(record)).toHaveLength(sent);
    showPages(page);
    await vi.waitFor(() => {
      expect(listed(record)).toEqual(["click, select"]);
    });
  });

  it("are sent once more to a panel that was hidden", async () => {
    state.folders = [folder("docs")];
    const { workers } = start();
    showPages(openPage(TEXT, "docs/page.md"));
    const record = openPanel();
    await vi.waitFor(() => {
      expect(listed(record)).toEqual(["click, select"]);
    });
    await settle();
    const before = pairsIn(record).length;
    const asked = workers[0]?.team.length;
    record.setVisible(false);
    record.posted.length = 0;
    record.setVisible(true);
    record.receive({ kind: "ready" });
    await settle();
    expect(before).toBeGreaterThan(0);
    expect(pairsIn(record)).toHaveLength(1);
    expect(workers[0]?.team).toHaveLength(asked ?? 0);
  });

  it("are looked for again after a Validate, not after a fix", async () => {
    state.folders = [folder("docs")];
    const { workers } = start();
    const page = openPage(TEXT, "docs/page.md");
    showPages(page);
    const record = openPanel();
    const searches = () =>
      workers[0]?.team.filter(
        (request) => request.kind === "pairs" && request.page !== undefined,
      ).length;
    await run("tulis.validate");
    await vi.waitFor(() => {
      expect(pairsIn(record).at(-1)?.question.pair).toBe(0);
    });
    expect(searches()).toBe(1);
    await run("tulis.validate");
    await vi.waitFor(() => {
      expect(searches()).toBe(2);
    });
    await run("tulis.recheckAfterFix", page.uri.toString());
    await settle();
    expect(searches()).toBe(2);
  });
});

describe("reviewing all fixes", () => {
  beforeEach(() => {
    state.folders = [folder("docs")];
  });

  const THREE = "login\nlogin\nlogin\n";
  const saved = (...checks: string[]): CountEvent => ({
    kind: "saved",
    checks,
  });
  const CHECK = "term.login.verb";

  async function checked(text = THREE) {
    const started = start();
    const page = openPage(text, "docs/page.md");
    const [editor] = showPages(page);
    if (editor === undefined) throw new Error("No editor.");
    const record = openPanel();
    await run("tulis.validate");
    return { ...started, page, editor, record };
  }

  /** The last list the panel was sent. */
  function list(record: WebviewViewRecord) {
    const found = record.posted
      .map((message) => parseToPanel(message))
      .findLast((message) => message?.kind === "flags");
    if (found?.kind !== "flags") throw new Error("No list.");
    return found;
  }

  async function button(record: WebviewViewRecord, words: string | undefined) {
    await vi.waitFor(() => {
      expect(list(record).review).toBe(words);
    });
  }

  it("goes from the button to the re-check and the count", async () => {
    const { workers, page, record } = await checked();
    await button(record, "Review all fixes (3)");
    record.receive({ kind: "review", list: list(record).list });
    await settle();
    expect(previews).toHaveLength(1);
    expect(page.getText()).toBe(THREE);
    previews[0]?.apply(0, 2);
    await vi.waitFor(() => {
      expect(workers[0]?.counts).toEqual([saved(CHECK, CHECK)]);
    });
    expect(page.getText()).toBe("log in\nlogin\nlog in\n");
    const address = page.uri.toString();
    expect(executed).toContainEqual({
      id: "tulis.recheckAfterFix",
      args: [address],
    });
    await run("tulis.recheckAfterFix", address);
    expect(workers[0]?.checks).toEqual([true, false]);
    await button(record, "Review all fixes (1)");
    // The re-check counts nothing more.
    expect(workers[0]?.counts).toHaveLength(1);

    // One undo takes them back, and the page is checked again.
    editPage(
      page,
      [{ range: new Range(0, 0, 3, 0), text: THREE }],
      // VS Code gives 1 as the reason for an undo.
      1,
    );
    await vi.waitFor(() => {
      expect(workers[0]?.checks).toEqual([true, false, false]);
    });
    await button(record, "Review all fixes (3)");
  });

  it("follows typing on a page with Windows line endings", async () => {
    const { workers, page, record } = await checked("login\r\nlogin\r\n");
    editPage(page, [{ range: new Range(0, 0, 0, 0), text: "New\r\n" }]);
    await button(record, "Review all fixes (2)");
    // Typing inside a word takes its flag and its fix away.
    editPage(page, [{ range: new Range(2, 2, 2, 2), text: "x" }]);
    await button(record, "Review all fixes (1)");
    record.receive({ kind: "review", list: list(record).list });
    await settle();
    expect(previews[0]?.rows).toHaveLength(1);
    previews[0]?.apply(0);
    await vi.waitFor(() => {
      expect(workers[0]?.counts).toEqual([saved(CHECK)]);
    });
    expect(page.getText()).toBe("New\r\nlog in\r\nloxgin\r\n");
  });

  it("has a command that does not wait for the answer", async () => {
    const { workers } = await checked();
    await expect(run("tulis.reviewAllFixes")).resolves.toBeUndefined();
    expect(previews).toHaveLength(1);
    previews[0]?.discard();
    await vi.waitFor(() => {
      expect(workers[0]?.counts).toEqual([{ kind: "preview" }]);
    });
  });

  it("says what is missing before there is anything to review", async () => {
    start();
    await run("tulis.reviewAllFixes");
    showPages(openPage(TEXT, "docs/notes.txt"));
    await run("tulis.reviewAllFixes");
    showPages(openPage(TEXT, "docs/page.md"));
    await run("tulis.reviewAllFixes");
    expect(informationMessages.map(({ message }) => message)).toEqual([
      "Open a Markdown or MDX page first, then run Validate.",
      "Open a Markdown or MDX page first, then run Validate.",
      "Run Validate first.",
    ]);
    expect(previews).toEqual([]);
  });

  it("says there are no fixes, and offers no button", async () => {
    const { record } = await checked("Nothing here.\n");
    await run("tulis.reviewAllFixes");
    expect(informationMessages.at(-1)?.message).toBe(
      "No automatic fixes on this page.",
    );
    expect(previews).toEqual([]);
    await button(record, undefined);
  });

  it("is paused before the folder is trusted", async () => {
    state.trusted = false;
    start();
    showPages(openPage(TEXT, "docs/page.md"));
    await run("tulis.reviewAllFixes");
    expect(informationMessages.at(-1)?.message).toBe(PAUSED.text);
    expect(previews).toEqual([]);
  });

  it("counts an answer that never comes as nothing", async () => {
    const { workers, page, dispose } = await checked();
    const listening = pageListenerCount();
    await run("tulis.reviewAllFixes");
    expect(pageListenerCount()).toBe(listening);
    closePage(page);
    await settle();
    expect(workers[0]?.counts).toEqual([]);
    dispose();
    expect(pageListenerCount()).toBe(0);
    previews[0]?.apply(0);
    await settle();
    expect(workers[0]?.counts).toEqual([]);
    expect(executed).toEqual([]);
  });

  /** The lightbulb's fix on the first line, and its command. */
  function lightbulb(page: FakeDocument) {
    const [action] = actionsAt(page, new Range(0, 2, 0, 2));
    const args: unknown[] = action?.command?.arguments ?? [];
    return {
      apply: () => {
        const changes = action?.edit?.replacements ?? [];
        editPage(
          page,
          changes.map(({ range, newText }) => ({ range, text: newText })),
        );
      },
      run: () => run(action?.command?.command ?? "", ...args),
    };
  }

  it("counts a lightbulb fix only once it is in the page", async () => {
    const { workers, page } = await checked();
    const offered = lightbulb(page);
    // Previewed and turned down: VS Code still runs the command.
    await offered.run();
    await settle();
    expect(workers[0]?.counts).toEqual([]);
    offered.apply();
    await offered.run();
    await settle();
    expect(workers[0]?.counts).toEqual([saved(CHECK)]);
  });

  it("counts a lightbulb fix after the new check, also one that waits", async () => {
    const { workers, page } = await checked();
    // The new check waits for this one.
    const running = run("tulis.validate");
    const offered = lightbulb(page);
    offered.apply();
    await offered.run();
    await running;
    await settle();
    expect(workers[0]?.kinds.slice(-3)).toEqual(["check", "check", "count"]);
  });

  it.each<[string, unknown[]]>([
    ["no version", []],
    ["a version that is text", ["1", CHECK]],
    ["a version that is no number", [Number.NaN, CHECK]],
    ["a version below zero", [-1, CHECK]],
    ["a check that is not one", [0, "words from a page"]],
    ["a check that is no text", [0, 7]],
  ])("counts nothing for a command with %s", async (_name, rest) => {
    const { workers, page } = await checked();
    await run("tulis.recheckAfterFix", page.uri.toString(), ...rest);
    await settle();
    expect(workers[0]?.counts).toEqual([]);
    // A request that the worker can't read would have made it crash.
    expect(workers).toHaveLength(1);
  });

  it("counts a lightbulb fix that has no check", async () => {
    const { workers, page } = await checked();
    await run("tulis.recheckAfterFix", page.uri.toString(), 0);
    await settle();
    expect(workers[0]?.counts).toEqual([saved()]);
  });

  it("counts the panel's Apply once", async () => {
    const { workers, page, editor, record } = await checked();
    moveCursor(editor, 0, 2);
    await vi.waitFor(() => {
      expect(list(record).current).toBe(0);
    });
    const click = { kind: "apply", list: list(record).list, index: 0 };
    record.receive(click);
    record.receive(click);
    await vi.waitFor(() => {
      expect(page.getText()).toBe("log in\nlogin\nlogin\n");
      expect(workers[0]?.counts).toHaveLength(1);
    });
    // What VS Code runs for the fix that applyFix put in.
    await run("tulis.recheckAfterFix", page.uri.toString());
    await settle();
    expect(workers[0]?.counts).toEqual([saved(CHECK)]);
  });
});

describe("what Tulis says after learning", () => {
  it("says that the docs are too few, and that the clone is shallow", async () => {
    FakeWorker.found = { tooFewDocs: { found: 3, needed: 5 }, shallow: true };
    state.folders = [folder("docs")];
    start();
    await settle();
    expect(informationMessages.map(({ message }) => message)).toEqual([
      "Tulis needs at least 5 docs to learn conventions and found 3.",
      "Shallow clone: past edits can't be used, so flags are less sure.",
    ]);
  });
});

describe("the settings and the cache commands, wired up", () => {
  async function checkedPage() {
    state.folders = [folder("docs")];
    const started = start();
    const page = openPage("Please login.\n", resolve("docs/page.md"));
    showPages(page);
    await settle();
    await registered.find(({ id }) => id === "tulis.validate")?.run();
    await settle();
    return { started, worker: () => started.workers[0] };
  }

  it("check the whole page once the setting is on", async () => {
    const { worker } = await checkedPage();
    state.settings = { "tulis.checkWholePage": true };
    changeSettings("tulis.checkWholePage");
    await settle();
    expect(worker()?.wholes).toEqual([false, true]);
    expect(worker()?.checks).toEqual([true, false]);
  });

  it("list the flags as problems while the setting is on", async () => {
    await checkedPage();
    expect(diagnosticCollections).toEqual([]);
    state.settings = { "tulis.showInProblems": true };
    changeSettings("tulis.showInProblems");
    expect(diagnosticCollections[0]?.listed.size).toBe(1);
    state.settings = {};
    changeSettings("tulis.showInProblems");
    expect(diagnosticCollections[0]?.disposed).toBe(true);
  });

  it("clear, learn and check again for a rebuild", async () => {
    const { worker } = await checkedPage();
    await registered.find(({ id }) => id === "tulis.rebuildIndex")?.run();
    await settle();
    const kinds = worker()?.kinds.filter((kind) => kind !== "pairs") ?? [];
    expect(kinds.slice(2)).toEqual(["clear", "index", "check"]);
    expect(informationMessages.at(-1)?.message).toBe(
      "Rebuilt: 0 conventions from 3 docs.",
    );
  });

  it("say only that it was rebuilt, and keep the learned notice for later", async () => {
    const memory = createMemento();
    state.folders = [folder("docs")];
    const started = start(undefined, memory);
    await settle();
    // The first learning found nothing, so nothing has been said yet.
    FakeWorker.conventions = 5;
    await registered.find(({ id }) => id === "tulis.rebuildIndex")?.run();
    await settle();
    expect(informationMessages.map(({ message }) => message)).toEqual([
      "Rebuilt: 5 conventions from 3 docs.",
    ]);
    expect([...memory.saved]).toEqual([]);
    expect(started.workers).toHaveLength(1);
  });

  it("clear without learning again", async () => {
    const { worker } = await checkedPage();
    await registered.find(({ id }) => id === "tulis.clearCache")?.run();
    await settle();
    expect(worker()?.kinds.filter((kind) => kind === "index")).toHaveLength(1);
    expect(informationMessages.at(-1)?.message).toBe(
      "Cache cleared. Tulis learns your docs again on the next Validate.",
    );
  });
});

describe("the house style report, wired up", () => {
  it("opens from its command, for the folder", async () => {
    state.folders = [folder("docs")];
    const started = start();
    await settle();
    void registered.find(({ id }) => id === "tulis.openReport")?.run();
    await settle();
    expect(webviewPanels.map(({ viewType }) => viewType)).toEqual([
      "tulis.report",
    ]);
    expect(started.workers[0]?.kinds).toContain("report");
    expect([...serializers.keys()]).toEqual(["tulis.report"]);
  });

  it("is offered with what was learned", async () => {
    FakeWorker.conventions = 5;
    state.folders = [folder("docs")];
    state.answer = "Open House Style Report";
    start();
    await settle();
    expect(informationMessages).toEqual([
      {
        message: "Tulis learned 5 conventions from 3 docs.",
        buttons: ["Open House Style Report"],
      },
    ]);
    expect(executed.map(({ id }) => id)).toContain("tulis.openReport");
  });

  it("is not opened before trust", async () => {
    state.trusted = false;
    start();
    await registered.find(({ id }) => id === "tulis.openReport")?.run();
    expect(webviewPanels).toEqual([]);
    expect(informationMessages.at(-1)?.message).toBe(
      "Tulis is paused until you trust this folder.",
    );
  });
});

describe("choosing a term, wired up", () => {
  it("lists, saves, learns again and checks again", async () => {
    FakeWorker.terms = [
      {
        id: "folder",
        words: [
          { word: "folder", docs: 2 },
          { word: "directory", docs: 1 },
        ],
        chosen: undefined,
      },
    ];
    state.folders = [folder("docs")];
    state.pick = 0;
    const started = start();
    const page = openPage("Please login.\n", resolve("docs/page.md"));
    showPages(page);
    await settle();
    await registered.find(({ id }) => id === "tulis.validate")?.run();
    await settle();
    await registered.find(({ id }) => id === "tulis.chooseTerm")?.run();
    await settle();
    const kinds =
      started.workers[0]?.kinds.filter((kind) => kind !== "pairs") ?? [];
    expect(kinds.slice(2)).toEqual(["terms", "choose-term", "index", "check"]);
    expect(informationMessages.map(({ message }) => message)).toContain(
      "Term saved. Commit .tulis/variants.yaml to share.",
    );
  });
});
