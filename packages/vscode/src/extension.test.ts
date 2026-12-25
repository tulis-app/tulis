import { EventEmitter } from "node:events";
import { resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { EngineWorker } from "./engine-host.js";
import { activate, type StartContext } from "./extension.js";
import {
  changeExtensions,
  changeFolders,
  channels,
  errorMessages,
  extensionListenerCount,
  folderReads,
  grantTrust,
  lookups,
  registered,
  reset,
  state,
  statusBarItems,
  type Disposable,
  type FakeFolder,
} from "./test-support/vscode.js";
import { parseRequest, type WorkerSetup } from "./worker/messages.js";

/** Answers each request with "indexed", unless told to stay quiet. */
class FakeWorker extends EventEmitter {
  readonly folders: string[] = [];
  terminated = false;
  quiet = false;

  postMessage(message: unknown): void {
    const request = parseRequest(message);
    if (request === undefined) throw new Error("Not a request.");
    this.folders.push(request.folder);
    if (this.quiet) return;
    setImmediate(() => {
      this.emit("message", {
        kind: "index-reply",
        id: request.id,
        outcome: { kind: "indexed", docs: 3, ms: 500 },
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

/** A context that notes which of its parts were read, and fake workers. */
function start(packageJSON: unknown = { version: "1.2.3" }): Started {
  const subscriptions: Disposable[] = [];
  const read: string[] = [];
  const workers: FakeWorker[] = [];
  const setups: WorkerSetup[] = [];
  const context: StartContext = { subscriptions, extension: { packageJSON } };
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

  it("registers two commands, one of which shows the log", () => {
    start();
    expect(registered.map((command) => command.id)).toEqual([
      "tulis.showLog",
      "tulis.validate",
    ]);
    registered[0]?.run();
    expect(channels[0]?.shown).toBe(1);
    expect(channels).toHaveLength(1);
  });

  it("hands everything it creates to VS Code to dispose", () => {
    const { dispose } = start();
    dispose();
    expect(channels.map((channel) => channel.disposed)).toEqual([true]);
    expect(registered.map((command) => command.disposed)).toEqual([true, true]);
  });

  it("reads only the subscriptions and the manifest", () => {
    const { read } = start();
    expect([...new Set(read)].sort()).toEqual(["extension", "subscriptions"]);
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
    expect(registered).toHaveLength(2);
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
      { subscriptions: [], extension: { packageJSON: {} } },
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
