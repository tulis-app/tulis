// Pages that close while something waits for them, and the way of a page's notes
// from the worker's answer to the panel.
import { EventEmitter } from "node:events";
import { resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Uri as RealUri, window } from "vscode";
import type { EngineWorker } from "./engine-host.js";
import { activate } from "./extension.js";
import { createHighlights } from "./highlights.js";
import {
  closePage,
  createMemento,
  createWebviewView,
  informationMessages,
  openPage,
  registered,
  reset,
  showPages,
  state,
  Uri,
  webviewProviders,
  type Disposable,
  type FakeDocument,
  type FakeWebviewView,
} from "./test-support/vscode.js";
import { createValidator, type Checked } from "./validate.js";
import { parseRequest, type EngineRequest } from "./worker/messages.js";

beforeEach(() => {
  reset();
  state.folders = [{ name: "docs", uri: Uri.file(resolve("docs")) }];
  // Without a git extension Tulis waits for one.
  state.extension = {
    isActive: true,
    exports: undefined,
    activate: () => Promise.resolve(undefined),
  };
});

afterEach(() => {
  vi.useRealTimers();
});

describe("a page that closes", () => {
  function setup() {
    const checked: string[] = [];
    const validator: {
      validatePage(page: FakeDocument): Checked;
      dispose(): void;
    } = createValidator({
      check: ({ file }) => {
        checked.push(file);
        return new Promise(() => undefined);
      },
      learning: () => undefined,
      highlights: createHighlights(),
      log: window.createOutputChannel("Tulis", { log: true }),
      isStopped: () => false,
      showStopped: () => undefined,
      chooseBranch: () => undefined,
    });
    return { checked, validator };
  }

  it("is not checked again, and nothing is said", async () => {
    const { checked, validator } = setup();
    const page = openPage("# A\n", resolve("docs/a.md"));
    closePage(page);
    await expect(validator.validatePage(page)).resolves.toBeUndefined();
    expect(checked).toEqual([]);
    expect(informationMessages).toEqual([]);
    validator.dispose();
  });

  it("leaves the clock of another page running", async () => {
    vi.useFakeTimers();
    const { validator } = setup();
    const closing = openPage("# A\n", resolve("docs/a.md"));
    void validator.validatePage(closing);
    void validator.validatePage(openPage("# B\n", resolve("docs/b.md")));
    closePage(closing);
    await vi.advanceTimersByTimeAsync(120_000);
    expect(informationMessages.map(({ message }) => message)).toEqual([
      "Not checked: this took too long. Try again.",
    ]);
    validator.dispose();
  });
});

interface ViewProvider {
  resolveWebviewView(view: FakeWebviewView, a: unknown, b: unknown): unknown;
}

function isViewProvider(value: unknown): value is ViewProvider {
  return (
    typeof value === "object" && value !== null && "resolveWebviewView" in value
  );
}

const INDEXED = {
  kind: "indexed",
  docs: 9,
  conventions: 1,
  ms: 1,
  tooFewDocs: undefined,
  shallow: false,
};
const NOTED = {
  kind: "checked",
  lines: "all",
  flags: [],
  notes: ["one note"],
};

/** Starts Tulis with a worker that gives the next of these for each kind. */
function start(outcomes: Record<string, unknown[]>) {
  const requests: EngineRequest[] = [];
  const subscriptions: Disposable[] = [];
  function startWorker(): EngineWorker {
    const worker = new EventEmitter();
    return Object.assign(worker, {
      postMessage(message: unknown): void {
        const request = parseRequest(message);
        if (request === undefined) throw new Error("A bad request.");
        requests.push(request);
        const { kind, id } = request;
        const outcome = outcomes[kind]?.shift();
        if (outcome === undefined) return;
        const reply = { kind: `${kind}-reply`, id, outcome };
        setImmediate(() => worker.emit("message", reply));
      },
      terminate: () => Promise.resolve(0),
    });
  }
  activate(
    {
      subscriptions,
      extension: { packageJSON: {} },
      extensionUri: RealUri.file(resolve("installed/tulis")),
      workspaceState: createMemento(),
    },
    startWorker,
  );
  return {
    requests,
    validate: () => registered.find(({ id }) => id === "tulis.validate")?.run(),
    dispose: () => {
      for (const subscription of subscriptions) subscription.dispose();
    },
  };
}

describe("the parts put together", () => {
  it("bring the notes of a checked page to the panel", async () => {
    const tulis = start({ index: [INDEXED], check: [NOTED] });
    const provider = webviewProviders.at(-1)?.provider;
    if (!isViewProvider(provider)) throw new Error("No view provider.");
    const panel = createWebviewView();
    provider.resolveWebviewView(panel.view, {}, {});
    panel.receive({ kind: "ready" });
    showPages(openPage("# A\n", resolve("docs/a.md")));
    await tulis.validate();
    await vi.waitFor(() => {
      expect(panel.posted).toContainEqual(
        expect.objectContaining({ kind: "flags", notes: ["one note"] }),
      );
    });
    tulis.dispose();
  });

  it("learn the folder again after a branch is chosen, then check", async () => {
    const missing = {
      kind: "failed",
      problem: "no-prod-branch",
      errorName: undefined,
    };
    const tulis = start({
      index: [missing, INDEXED],
      check: [missing, NOTED],
      branches: [{ kind: "branches", names: ["trunk"] }],
      "choose-branch": [{ kind: "saved" }],
    });
    state.answer = "Choose Branch";
    state.pick = 0;
    showPages(openPage("# A\n", resolve("docs/a.md")));
    await tulis.validate();
    const kinds = () =>
      tulis.requests.map(({ kind }) => kind).filter((kind) => kind !== "pairs");
    await vi.waitFor(() => {
      expect(kinds()).toEqual([
        "index",
        "check",
        "branches",
        "choose-branch",
        "index",
        "check",
      ]);
    });
    expect(
      tulis.requests.findLast(({ kind }) => kind === "check"),
    ).toMatchObject({ file: resolve("docs/a.md"), count: true });
    tulis.dispose();
  });

  it("look for word pairs again after the cache was cleared", async () => {
    const tulis = start({
      index: [INDEXED],
      check: [NOTED],
      clear: [{ kind: "cleared", had: true }],
      pairs: Array.from({ length: 9 }, () => ({
        kind: "found",
        pairs: [],
        onPage: [],
      })),
    });
    const provider = webviewProviders.at(-1)?.provider;
    if (!isViewProvider(provider)) throw new Error("No view provider.");
    const panel = createWebviewView();
    provider.resolveWebviewView(panel.view, {}, {});
    panel.receive({ kind: "ready" });
    showPages(openPage("# A\n", resolve("docs/a.md")));
    await tulis.validate();
    // Until all the looks that a check leads to have been asked for.
    await new Promise((done) => setTimeout(done, 200));
    expect(tulis.requests.at(-1)?.kind).toBe("pairs");
    await registered.find(({ id }) => id === "tulis.clearCache")?.run();
    await vi.waitFor(() => {
      expect(tulis.requests.slice(-2).map(({ kind }) => kind)).toEqual([
        "clear",
        "pairs",
      ]);
    });
    tulis.dispose();
  });

  it("read an open report again once its folder is learned again", async () => {
    const report = { kind: "report", blocks: [] };
    const tulis = start({
      index: [INDEXED, INDEXED],
      report: [report, report],
      clear: [{ kind: "cleared", had: true }],
    });
    await registered.find(({ id }) => id === "tulis.openReport")?.run();
    await registered.find(({ id }) => id === "tulis.rebuildIndex")?.run();
    const kinds = () =>
      tulis.requests.map(({ kind }) => kind).filter((kind) => kind !== "pairs");
    await vi.waitFor(() => {
      expect(kinds().slice(-3)).toEqual(["clear", "index", "report"]);
    });
    tulis.dispose();
  });

  it("learn and check again after a term is chosen", async () => {
    const group = {
      id: "folder",
      words: [
        { word: "folder", docs: 3 },
        { word: "directory", docs: 1 },
      ],
      chosen: undefined,
    };
    const tulis = start({
      index: [INDEXED, INDEXED],
      check: [NOTED, NOTED],
      terms: [{ kind: "terms", groups: [group] }],
      "choose-term": [{ kind: "saved" }],
    });
    state.pick = 0;
    showPages(openPage("# A\n", resolve("docs/a.md")));
    await tulis.validate();
    await registered.find(({ id }) => id === "tulis.chooseTerm")?.run();
    const kinds = () =>
      tulis.requests.map(({ kind }) => kind).filter((kind) => kind !== "pairs");
    await vi.waitFor(() => {
      expect(kinds().slice(2)).toEqual([
        "terms",
        "choose-term",
        "index",
        "check",
      ]);
    });
    tulis.dispose();
  });

  it.each<[string, unknown[], boolean]>([
    ["another folder is learned", [INDEXED], false],
    ["a cache is waiting to be cleared", [INDEXED, INDEXED], true],
  ])("give no check up while %s", async (_name, index, clearing) => {
    state.folders = ["docs", "other"].map((name) => ({
      name,
      uri: Uri.file(resolve(name)),
    }));
    const tulis = start({ index });
    showPages(openPage("# A\n", resolve("docs/a.md")));
    await vi.waitFor(() => {
      expect(tulis.requests.map(({ kind }) => kind)).toContain("index");
    });
    await new Promise((done) => setTimeout(done, 50));
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    // Neither the clear nor the check is answered.
    if (clearing) {
      void registered.find(({ id }) => id === "tulis.clearCache")?.run();
    }
    void tulis.validate();
    await vi.advanceTimersByTimeAsync(200_000);
    expect(tulis.requests.map(({ kind }) => kind)).toContain("check");
    expect(informationMessages.map(({ message }) => message)).not.toContain(
      "Not checked: this took too long. Try again.",
    );
    tulis.dispose();
  });
});
