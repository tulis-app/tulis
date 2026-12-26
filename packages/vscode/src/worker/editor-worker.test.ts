// The entry only, with stand-ins for the thread and the indexer.
import { EventEmitter } from "node:events";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { FolderTurns } from "./folder-turns.js";
import type { PairAnswerer } from "./pair-answerer.js";
import type {
  CheckOutcome,
  CheckRequest,
  EvidenceOutcome,
  EvidenceRequest,
  ExampleOutcome,
  ExampleRequest,
  IndexOutcome,
  WorkerSetup,
} from "./messages.js";

const state = vi.hoisted(
  (): {
    data: unknown;
    port: unknown;
    setups: WorkerSetup[];
    turns: FolderTurns[];
    /** Learning ends when this does. */
    learned: Promise<void>;
    indexFails: boolean;
    /** The folders whose past edits were read. */
    discovered: [WorkerSetup, string][];
    /** Reading past edits ends when this does. */
    reading: Promise<void>;
    /** What was given to count. */
    counted: unknown[];
  } => ({
    data: undefined,
    port: null,
    setups: [],
    turns: [],
    learned: Promise.resolve(),
    indexFails: false,
    discovered: [],
    reading: Promise.resolve(),
    counted: [],
  }),
);

vi.mock("./pair-discovery.js", () => ({
  openDiscovery: (
    setup: WorkerSetup,
    folder: string,
  ): Promise<() => Promise<void>> => {
    state.discovered.push([setup, folder]);
    return Promise.resolve(() => state.reading);
  },
}));

// Each says back what it was asked, to show the reply carries its outcome.
vi.mock("./dismisser.js", () => ({
  createDismisser: () => ({
    dismiss: ({ check }: { check: string }) =>
      Promise.resolve({ kind: "saved", total: check.length, hiddenFrom: 5 }),
  }),
}));

// Never ends, so the reply can't have waited for it.
vi.mock("./fix-counter.js", () => ({
  createFixCounter: (_setup: WorkerSetup, turns: FolderTurns) => {
    state.turns.push(turns);
    return {
      count: (request: unknown): Promise<void> => {
        state.counted.push(request);
        return new Promise(() => undefined);
      },
    };
  },
}));

vi.mock("./pair-finder.js", () => ({
  createPairFinder: () => ({
    find: ({ folder }: { folder: string }) =>
      Promise.resolve({
        kind: "failed",
        problem: "other",
        errorName: folder,
      }),
  }),
}));

vi.mock("./pair-answerer.js", () => ({
  createPairAnswerer: (): PairAnswerer => ({
    answer: ({ pair, words }) =>
      Promise.resolve({
        kind: "saved",
        switchedOff: [{ id: pair, words }],
      }),
  }),
}));

vi.mock("node:worker_threads", () => ({
  get workerData() {
    return state.data;
  },
  get parentPort() {
    return state.port;
  },
}));

vi.mock("./page-checker.js", () => ({
  createPageChecker: (_setup: WorkerSetup, turns: FolderTurns) => {
    state.turns.push(turns);
    return {
      check: (request: CheckRequest): Promise<CheckOutcome> =>
        Promise.resolve({
          kind: "not-checked",
          reason: {
            kind: "too-large",
            size: request.text.length,
            limit: request.file.length,
          },
        }),
    };
  },
}));

vi.mock("./evidence-finder.js", () => ({
  createEvidenceFinder: (_setup: WorkerSetup, turns: FolderTurns) => {
    state.turns.push(turns);
    return {
      find: (request: EvidenceRequest): Promise<EvidenceOutcome> =>
        Promise.resolve({
          kind: "failed",
          problem: "other",
          errorName: request.subject.kind,
        }),
      read: (request: ExampleRequest): Promise<ExampleOutcome> =>
        Promise.resolve({
          kind: "read",
          text: request.blob,
          ownCopy: request.file,
        }),
    };
  },
}));

vi.mock("./folder-indexer.js", () => ({
  createFolderIndexer: (setup: WorkerSetup) => {
    state.setups.push(setup);
    return {
      index: async (folder: string): Promise<IndexOutcome> => {
        await state.learned;
        return state.indexFails
          ? { kind: "failed", problem: "no-git", errorName: undefined }
          : {
              kind: "indexed",
              docs: folder.length,
              conventions: 0,
              ms: 1,
              tooFewDocs: undefined,
              shallow: false,
            };
      },
      settled: () => state.learned,
    };
  },
}));

class Port extends EventEmitter {
  readonly posted: unknown[] = [];
  postMessage(value: unknown): void {
    this.posted.push(value);
  }
}

async function start(): Promise<void> {
  vi.resetModules();
  await import("./editor-worker.js");
}

describe("the worker entry", () => {
  let port: Port;

  beforeEach(() => {
    port = new Port();
    state.port = port;
    state.data = { gitPath: "/usr/bin/git" };
    state.setups.length = 0;
    state.turns.length = 0;
    state.learned = Promise.resolve();
    state.indexFails = false;
    state.discovered.length = 0;
    state.reading = new Promise(() => undefined);
  });

  it("posts one reply for each request", async () => {
    await start();
    port.emit("message", { kind: "index", id: 3, folder: "ab" });
    port.emit("message", { kind: "index", id: 4, folder: "abc" });
    await vi.waitFor(() => {
      expect(port.posted).toHaveLength(2);
    });
    expect(port.posted).toEqual([
      {
        kind: "index-reply",
        id: 3,
        outcome: {
          kind: "indexed",
          docs: 2,
          conventions: 0,
          ms: 1,
          tooFewDocs: undefined,
          shallow: false,
        },
      },
      {
        kind: "index-reply",
        id: 4,
        outcome: {
          kind: "indexed",
          docs: 3,
          conventions: 0,
          ms: 1,
          tooFewDocs: undefined,
          shallow: false,
        },
      },
    ]);
    expect(state.setups).toEqual([{ gitPath: "/usr/bin/git" }]);
  });

  it("answers a count before it is counted", async () => {
    state.counted.length = 0;
    await start();
    const request = {
      kind: "count",
      id: 11,
      folder: "ab",
      event: { kind: "preview" },
    };
    port.emit("message", request);
    expect(port.posted).toEqual([{ kind: "count-reply", id: 11 }]);
    expect(state.counted).toEqual([request]);
  });

  it("gives checks, searches and counts the same turns", async () => {
    await start();
    const [first, ...others] = state.turns;
    expect(others).toHaveLength(2);
    for (const turns of others) expect(turns).toBe(first);
  });

  it("answers a check request with the page's outcome", async () => {
    await start();
    port.emit("message", {
      kind: "check",
      id: 5,
      folder: "ab",
      file: "ab.md",
      text: "word",
      count: true,
      whole: false,
    });
    await vi.waitFor(() => {
      expect(port.posted).toHaveLength(1);
    });
    expect(port.posted).toEqual([
      {
        kind: "check-reply",
        id: 5,
        outcome: {
          kind: "not-checked",
          reason: { kind: "too-large", size: 4, limit: 5 },
        },
      },
    ]);
  });

  it("answers both requests about evidence", async () => {
    await start();
    const blob = "a".repeat(40);
    port.emit("message", {
      kind: "evidence",
      id: 6,
      folder: "ab",
      file: "ab.md",
      subject: { kind: "template", hash: "abc" },
    });
    port.emit("message", {
      kind: "example",
      id: 7,
      folder: "ab",
      file: "docs/a.md",
      blob,
    });
    await vi.waitFor(() => {
      expect(port.posted).toHaveLength(2);
    });
    expect(port.posted).toEqual([
      {
        kind: "evidence-reply",
        id: 6,
        outcome: { kind: "failed", problem: "other", errorName: "template" },
      },
      {
        kind: "example-reply",
        id: 7,
        outcome: { kind: "read", text: blob, ownCopy: "docs/a.md" },
      },
    ]);
  });

  it.each([
    [
      { kind: "dismiss", id: 8, folder: "ab", check: "term.sign-in" },
      {
        kind: "dismiss-reply",
        id: 8,
        outcome: { kind: "saved", total: 12, hiddenFrom: 5 },
      },
    ],
    [
      { kind: "pairs", id: 9, folder: "ab", page: undefined },
      {
        kind: "pairs-reply",
        id: 9,
        outcome: { kind: "failed", problem: "other", errorName: "ab" },
      },
    ],
    [
      {
        kind: "answer",
        id: 10,
        folder: "ab",
        pair: "click-select",
        words: ["click", "select"],
        answer: "no",
      },
      {
        kind: "answer-reply",
        id: 10,
        outcome: {
          kind: "saved",
          switchedOff: [{ id: "click-select", words: ["click", "select"] }],
        },
      },
    ],
  ])("answers $kind with a reply of its own kind", async (request, reply) => {
    await start();
    port.emit("message", request);
    await vi.waitFor(() => {
      expect(port.posted).toHaveLength(1);
    });
    expect(port.posted).toEqual([reply]);
  });

  it("reads past edits after learning, and answers without them", async () => {
    let finish: () => void = () => undefined;
    state.learned = new Promise((resolve) => {
      finish = resolve;
    });
    await start();
    port.emit("message", { kind: "index", id: 1, folder: "ab" });
    await new Promise((resolve) => setImmediate(resolve));
    expect(state.discovered).toEqual([]);
    finish();
    await vi.waitFor(() => {
      expect(state.discovered).toEqual([[{ gitPath: "/usr/bin/git" }, "ab"]]);
      expect(port.posted).toHaveLength(1);
    });
  });

  const page = { folder: "ab", file: "ab.md" };
  it.each([
    { ...page, kind: "check", text: "word", count: true, whole: false },
    { ...page, kind: "evidence", subject: { kind: "template", hash: "abc" } },
    { kind: "example", folder: "ab", file: "a.md", blob: "a".repeat(40) },
    { kind: "dismiss", folder: "ab", check: "term.sign-in" },
  ])("answers $kind while past edits are read", async (request) => {
    await start();
    port.emit("message", { kind: "index", id: 1, folder: "ab" });
    await vi.waitFor(() => {
      expect(port.posted).toHaveLength(1);
    });
    port.emit("message", { ...request, id: 2 });
    await vi.waitFor(() => {
      expect(port.posted).toHaveLength(2);
    });
  });

  it.each(["before", "after"])(
    "answers about pairs asked %s learning ends, once past edits are read",
    async (when) => {
      let finish: () => void = () => undefined;
      state.reading = new Promise((resolve) => {
        finish = resolve;
      });
      await start();
      const [turns] = state.turns;
      if (turns === undefined) throw new Error("no turns");
      // Keeps the learning from starting until the pairs are asked for.
      let free: () => void = () => undefined;
      if (when === "before") {
        void turns.run("ab", () => new Promise<void>((done) => (free = done)));
      }
      port.emit("message", { kind: "index", id: 1, folder: "ab" });
      if (when === "after") {
        await vi.waitFor(() => {
          expect(port.posted).toHaveLength(1);
        });
      }
      port.emit("message", { kind: "pairs", id: 2, folder: "ab" });
      await new Promise((resolve) => setImmediate(resolve));
      free();
      await new Promise((resolve) => setImmediate(resolve));
      expect(port.posted).toEqual([expect.objectContaining({ id: 1 })]);
      finish();
      await vi.waitFor(() => {
        expect(port.posted).toHaveLength(2);
      });
    },
  );

  it("reads past edits only after the folder's other work", async () => {
    await start();
    const [turns] = state.turns;
    if (turns === undefined) throw new Error("no turns");
    let finish: () => void = () => undefined;
    const work = new Promise<void>((resolve) => {
      finish = resolve;
    });
    void turns.run("ab", () => work);
    port.emit("message", { kind: "index", id: 1, folder: "ab" });
    await new Promise((resolve) => setImmediate(resolve));
    expect(state.discovered).toEqual([]);
    finish();
    await vi.waitFor(() => {
      expect(state.discovered).toHaveLength(1);
    });
  });

  it("reads no past edits for a folder that was not learned", async () => {
    state.indexFails = true;
    await start();
    port.emit("message", { kind: "index", id: 1, folder: "ab" });
    await new Promise((resolve) => setImmediate(resolve));
    expect(port.posted).toHaveLength(1);
    expect(state.discovered).toEqual([]);
  });

  it("refuses to start with a wrong setup", async () => {
    state.data = { gitPath: 1 };
    await expect(start()).rejects.toThrow("not started the way it expects");
    expect(port.listenerCount("message")).toBe(0);
  });

  it("refuses to start outside a worker", async () => {
    state.port = null;
    await expect(start()).rejects.toThrow("not started the way it expects");
  });

  it("throws at a message it can't read", async () => {
    await start();
    expect(() => port.emit("message", { kind: "other" })).toThrow("can't read");
    expect(port.posted).toEqual([]);
  });
});
