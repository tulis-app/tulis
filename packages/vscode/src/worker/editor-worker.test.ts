// The entry only, with stand-ins for the thread and the indexer.
import { EventEmitter } from "node:events";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { FolderTurns } from "./folder-turns.js";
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
  } => ({ data: undefined, port: null, setups: [], turns: [] }),
);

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
      index: (folder: string): Promise<IndexOutcome> =>
        Promise.resolve({ kind: "indexed", docs: folder.length, ms: 1 }),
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
        outcome: { kind: "indexed", docs: 2, ms: 1 },
      },
      {
        kind: "index-reply",
        id: 4,
        outcome: { kind: "indexed", docs: 3, ms: 1 },
      },
    ]);
    expect(state.setups).toEqual([{ gitPath: "/usr/bin/git" }]);
  });

  it("gives checks and searches the same turns", async () => {
    await start();
    const [checks, searches] = state.turns;
    expect(state.turns).toHaveLength(2);
    expect(searches).toBe(checks);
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
