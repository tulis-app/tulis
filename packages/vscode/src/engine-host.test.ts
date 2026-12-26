import { MAX_COUNTED_CHECKS } from "./worker/count-messages.js";
import { parseRequest } from "./worker/messages.js";
import { EventEmitter } from "node:events";
import { Worker, type ResourceLimits } from "node:worker_threads";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createEngineHost,
  type EngineHost,
  type EngineHostOptions,
  type EngineWorker,
} from "./engine-host.js";
import { makeFlag } from "./test-support/flags.js";

const STOPPED = { kind: "stopped" };

class FakeWorker extends EventEmitter {
  readonly sent: unknown[] = [];
  terminations = 0;
  postMessage(value: unknown): void {
    this.sent.push(value);
  }
  terminate(): Promise<number> {
    this.terminations += 1;
    return Promise.resolve(1);
  }
}

const outcome = (docs: number) =>
  ({
    kind: "indexed",
    docs,
    conventions: 0,
    ms: 1,
    tooFewDocs: undefined,
    shallow: false,
  }) as const;
const reply = (id: number, docs = id) => ({
  kind: "index-reply",
  id,
  outcome: outcome(docs),
});
const request = (id: number, folder: string) => ({
  kind: "index",
  id,
  folder,
});

const page = (name: string) => ({
  folder: "/docs",
  file: `/docs/${name}.md`,
  text: `# ${name}\r\n\r\nNot saved yet.\n`,
  count: true,
  whole: false,
});
const checked = (line: number) =>
  ({
    kind: "checked",
    lines: "all",
    notes: [],
    flags: [
      makeFlag({
        start: { line, character: 0 },
        end: { line, character: 1 },
      }),
    ],
  }) as const;
const checkReply = (id: number, line = id) => ({
  kind: "check-reply",
  id,
  outcome: checked(line),
});
const checkRequest = (id: number, name: string) => ({
  kind: "check",
  id,
  ...page(name),
});

function setup(overrides: Partial<EngineHostOptions> = {}) {
  const workers: FakeWorker[] = [];
  const calls = { restarts: 0, stops: 0 };
  const host = createEngineHost({
    startWorker: () => {
      const worker = new FakeWorker();
      workers.push(worker);
      return worker;
    },
    onRestart: () => {
      calls.restarts += 1;
    },
    onStopped: () => {
      calls.stops += 1;
    },
    ...overrides,
  });
  return { host, workers, calls };
}

function workerAt(workers: readonly FakeWorker[], index: number): FakeWorker {
  const worker = workers[index];
  if (worker === undefined) throw new Error(`no worker ${String(index)}`);
  return worker;
}

describe("requests", () => {
  it("starts the worker at the first request, not before", () => {
    const { host, workers } = setup();
    expect(workers).toHaveLength(0);
    void host.indexFolder("/a");
    void host.indexFolder("/b");
    expect(workers).toHaveLength(1);
    expect(workerAt(workers, 0).sent).toEqual([
      request(1, "/a"),
      request(2, "/b"),
    ]);
  });

  it("gives each request the answer with its id", async () => {
    const { host, workers } = setup();
    const first = host.indexFolder("/a");
    const second = host.indexFolder("/b");
    workerAt(workers, 0).emit("message", reply(2, 20));
    workerAt(workers, 0).emit("message", reply(1, 10));
    await expect(first).resolves.toEqual(outcome(10));
    await expect(second).resolves.toEqual(outcome(20));
  });

  it("drops a reply with an unknown id", async () => {
    const { host, workers, calls } = setup();
    const first = host.indexFolder("/a");
    workerAt(workers, 0).emit("message", reply(99));
    workerAt(workers, 0).emit("message", reply(1));
    workerAt(workers, 0).emit("message", reply(1));
    await expect(first).resolves.toEqual(outcome(1));
    expect(calls).toEqual({ restarts: 0, stops: 0 });
    expect(workers).toHaveLength(1);
  });
});

describe("a first crash", () => {
  it.each(["error", "messageerror", "exit"])(
    "is caused by an %s event, and resends what is unanswered",
    async (event) => {
      const { host, workers, calls } = setup();
      const answered = host.indexFolder("/a");
      const second = host.indexFolder("/b");
      const third = host.indexFolder("/c");
      workerAt(workers, 0).emit("message", reply(1));
      workerAt(workers, 0).emit(event, event === "exit" ? 0 : new Error("x"));
      expect(calls).toEqual({ restarts: 1, stops: 0 });
      expect(workers).toHaveLength(2);
      expect(workerAt(workers, 0).terminations).toBe(1);
      expect(workerAt(workers, 1).sent).toEqual([
        request(2, "/b"),
        request(3, "/c"),
      ]);
      workerAt(workers, 1).emit("message", reply(2));
      workerAt(workers, 1).emit("message", reply(3));
      await expect(answered).resolves.toEqual(outcome(1));
      await expect(second).resolves.toEqual(outcome(2));
      await expect(third).resolves.toEqual(outcome(3));
    },
  );

  it("is caused by a reply that does not parse", () => {
    const { host, workers, calls } = setup();
    void host.indexFolder("/a");
    workerAt(workers, 0).emit("message", { kind: "index-reply", id: 1 });
    expect(calls).toEqual({ restarts: 1, stops: 0 });
    expect(workerAt(workers, 0).terminations).toBe(1);
    expect(workerAt(workers, 1).sent).toEqual([request(1, "/a")]);
  });

  it("is caused by startWorker throwing", () => {
    const good = new FakeWorker();
    let starts = 0;
    const { host, calls } = setup({
      startWorker: () => {
        starts += 1;
        if (starts === 1) throw new Error("no thread");
        return good;
      },
    });
    void host.indexFolder("/a");
    expect(calls).toEqual({ restarts: 1, stops: 0 });
    expect(good.sent).toEqual([request(1, "/a")]);
  });

  it("is caused by postMessage throwing on a new worker", () => {
    const bad = new FakeWorker();
    bad.postMessage = () => {
      throw new Error("cannot clone");
    };
    const good = new FakeWorker();
    const queue: EngineWorker[] = [bad, good];
    const { host, calls } = setup({
      startWorker: () => queue.shift() ?? good,
    });
    void host.indexFolder("/a");
    void host.indexFolder("/b");
    expect(calls).toEqual({ restarts: 1, stops: 0 });
    expect(bad.terminations).toBe(1);
    expect(good.sent).toEqual([request(1, "/a"), request(2, "/b")]);
  });

  it("is caused by postMessage throwing on a running worker", () => {
    const { host, workers, calls } = setup();
    void host.indexFolder("/a");
    const running = workerAt(workers, 0);
    running.postMessage = () => {
      throw new Error("cannot clone");
    };
    void host.indexFolder("/b");
    expect(calls).toEqual({ restarts: 1, stops: 0 });
    expect(running.terminations).toBe(1);
    expect(workerAt(workers, 1).sent).toEqual([
      request(1, "/a"),
      request(2, "/b"),
    ]);
  });

  it("leaves no unhandled rejection when terminate fails", async () => {
    const unhandled: unknown[] = [];
    const record = (error: unknown) => unhandled.push(error);
    process.on("unhandledRejection", record);
    try {
      const { host, workers } = setup();
      void host.indexFolder("/a");
      workerAt(workers, 0).terminate = () => Promise.reject(new Error("gone"));
      workerAt(workers, 0).emit("exit", 1);
      // Node reports unhandled rejections before the next setImmediate.
      await new Promise((resolve) => setImmediate(resolve));
      expect(workers).toHaveLength(2);
      expect(unhandled).toEqual([]);
    } finally {
      process.off("unhandledRejection", record);
    }
  });

  it("counts once although error and exit both fire", () => {
    const { host, workers, calls } = setup();
    void host.indexFolder("/a");
    workerAt(workers, 0).emit("error", new Error("x"));
    workerAt(workers, 0).emit("exit", 1);
    expect(calls).toEqual({ restarts: 1, stops: 0 });
    expect(workers).toHaveLength(2);
  });

  it("ignores everything from the replaced worker", async () => {
    const { host, workers, calls } = setup();
    const first = host.indexFolder("/a");
    const old = workerAt(workers, 0);
    old.emit("error", new Error("x"));
    old.emit("message", reply(1, 50));
    old.emit("message", "nonsense");
    old.emit("messageerror", new Error("x"));
    old.emit("error", new Error("again"));
    workerAt(workers, 1).emit("message", reply(1, 7));
    await expect(first).resolves.toEqual(outcome(7));
    expect(calls).toEqual({ restarts: 1, stops: 0 });
    expect(workers).toHaveLength(2);
  });

  it("starts a new worker at once when the worker was idle", async () => {
    const { host, workers, calls } = setup();
    const first = host.indexFolder("/a");
    workerAt(workers, 0).emit("message", reply(1));
    await first;
    workerAt(workers, 0).emit("exit", 0);
    expect(calls).toEqual({ restarts: 1, stops: 0 });
    expect(workers).toHaveLength(2);
    expect(workerAt(workers, 1).sent).toEqual([]);
  });

  it("still restarts when onRestart throws", () => {
    const { host, workers } = setup({
      onRestart: () => {
        throw new Error("callback");
      },
    });
    void host.indexFolder("/a");
    workerAt(workers, 0).emit("exit", 1);
    expect(workerAt(workers, 1).sent).toEqual([request(1, "/a")]);
  });

  it("starts one worker when onRestart makes a request", () => {
    const context = setup({
      onRestart: () => {
        void context.host.indexFolder("/b");
      },
    });
    void context.host.indexFolder("/a");
    workerAt(context.workers, 0).emit("exit", 1);
    expect(context.workers).toHaveLength(2);
    expect(workerAt(context.workers, 1).sent).toEqual([
      request(1, "/a"),
      request(2, "/b"),
    ]);
  });

  it("starts nothing when onRestart closes the host", async () => {
    const context = setup({
      onRestart: () => {
        void context.host.close();
      },
    });
    const first = context.host.indexFolder("/a");
    workerAt(context.workers, 0).emit("exit", 1);
    await expect(first).resolves.toEqual(STOPPED);
    expect(context.workers).toHaveLength(1);
  });
});

describe("a second crash", () => {
  it("stops the host for good", async () => {
    const { host, workers, calls } = setup();
    const first = host.indexFolder("/a");
    workerAt(workers, 0).emit("exit", 1);
    workerAt(workers, 1).emit("message", reply(1));
    await first;
    const second = host.indexFolder("/b");
    const third = host.indexFolder("/c");
    workerAt(workers, 1).emit("error", new Error("much later"));
    workerAt(workers, 1).emit("exit", 1);
    await expect(second).resolves.toEqual(STOPPED);
    await expect(third).resolves.toEqual(STOPPED);
    await expect(host.indexFolder("/d")).resolves.toEqual(STOPPED);
    expect(calls).toEqual({ restarts: 1, stops: 1 });
    expect(workers).toHaveLength(2);
    expect(workerAt(workers, 1).terminations).toBe(1);
  });

  it("is reached when startWorker always throws", async () => {
    const { host, calls } = setup({
      startWorker: () => {
        throw new Error("no thread");
      },
    });
    await expect(host.indexFolder("/a")).resolves.toEqual(STOPPED);
    expect(calls).toEqual({ restarts: 1, stops: 1 });
  });

  it("sends nothing more to a worker whose send failed", async () => {
    const first = new FakeWorker();
    const second = new FakeWorker();
    let posts = 0;
    second.postMessage = () => {
      posts += 1;
      throw new Error("cannot clone");
    };
    const queue = [first, second];
    const { host } = setup({
      startWorker: () => queue.shift() ?? second,
    });
    const answers = [host.indexFolder("/a"), host.indexFolder("/b")];
    first.emit("exit", 1);
    await expect(Promise.all(answers)).resolves.toEqual([STOPPED, STOPPED]);
    expect(posts).toBe(1);
  });

  it("settles requests although onStopped throws", async () => {
    const { host, workers } = setup({
      onStopped: () => {
        throw new Error("callback");
      },
    });
    const first = host.indexFolder("/a");
    workerAt(workers, 0).emit("exit", 1);
    workerAt(workers, 1).emit("exit", 1);
    await expect(first).resolves.toEqual(STOPPED);
  });
});

describe("close", () => {
  it("terminates the worker and settles what is unanswered", async () => {
    const { host, workers, calls } = setup();
    const first = host.indexFolder("/a");
    const worker = workerAt(workers, 0);
    await host.close();
    worker.emit("exit", 1);
    worker.emit("message", reply(1));
    await expect(first).resolves.toEqual(STOPPED);
    await expect(host.indexFolder("/b")).resolves.toEqual(STOPPED);
    expect(worker.terminations).toBe(1);
    expect(workers).toHaveLength(1);
    expect(calls).toEqual({ restarts: 0, stops: 0 });
  });

  it("is safe before any request and twice", async () => {
    const { host, workers, calls } = setup();
    await host.close();
    await host.close();
    await expect(host.indexFolder("/a")).resolves.toEqual(STOPPED);
    expect(workers).toHaveLength(0);
    expect(calls).toEqual({ restarts: 0, stops: 0 });
  });

  it("makes a second call wait for the worker to end too", async () => {
    const worker = new FakeWorker();
    let end: (code: number) => void = () => undefined;
    const ended = new Promise<number>((resolve) => {
      end = resolve;
    });
    worker.terminate = () => ended;
    const { host } = setup({ startWorker: () => worker });
    void host.indexFolder("/a");
    const done: string[] = [];
    const first = host.close().then(() => done.push("first"));
    const second = host.close().then(() => done.push("second"));
    await new Promise((resolve) => setImmediate(resolve));
    expect(done).toEqual([]);
    end(0);
    await Promise.all([first, second]);
    expect(done).toEqual(["first", "second"]);
  });

  it("does not reject when terminate fails", async () => {
    const worker = new FakeWorker();
    worker.terminate = () => Promise.reject(new Error("gone"));
    const { host } = setup({ startWorker: () => worker });
    void host.indexFolder("/a");
    await expect(host.close()).resolves.toBeUndefined();
  });
});

describe("checking a page", () => {
  it("sends the page and gives back the answer", async () => {
    const { host, workers } = setup();
    const answer = host.checkPage(page("a"));
    expect(workers).toHaveLength(1);
    expect(workerAt(workers, 0).sent).toStrictEqual([checkRequest(1, "a")]);
    workerAt(workers, 0).emit("message", checkReply(1, 4));
    await expect(answer).resolves.toEqual(checked(4));
  });

  it("sends only the page's own fields", () => {
    const { host, workers } = setup();
    void host.checkPage({ ...page("a"), ...{ more: 1 } });
    void host.checkPage({ ...page("b"), count: false, whole: false });
    expect(workerAt(workers, 0).sent).toStrictEqual([
      checkRequest(1, "a"),
      { ...checkRequest(2, "b"), count: false, whole: false },
    ]);
  });

  it("matches mixed requests answered out of order", async () => {
    const { host, workers, calls } = setup();
    const index = host.indexFolder("/a");
    const first = host.checkPage(page("b"));
    const other = host.indexFolder("/c");
    const second = host.checkPage(page("d"));
    const worker = workerAt(workers, 0);
    worker.emit("message", checkReply(4, 40));
    worker.emit("message", reply(3, 30));
    worker.emit("message", checkReply(2, 20));
    worker.emit("message", reply(1, 10));
    await expect(index).resolves.toEqual(outcome(10));
    await expect(first).resolves.toEqual(checked(20));
    await expect(other).resolves.toEqual(outcome(30));
    await expect(second).resolves.toEqual(checked(40));
    expect(calls).toEqual({ restarts: 0, stops: 0 });
  });

  it("drops a check answer with an unknown id", async () => {
    const { host, workers, calls } = setup();
    const answer = host.indexFolder("/a");
    workerAt(workers, 0).emit("message", checkReply(99));
    workerAt(workers, 0).emit("message", reply(1));
    workerAt(workers, 0).emit("message", checkReply(1));
    await expect(answer).resolves.toEqual(outcome(1));
    expect(calls).toEqual({ restarts: 0, stops: 0 });
  });

  it("treats a check answer to an index request as a crash", async () => {
    const { host, workers, calls } = setup();
    const answer = host.indexFolder("/a");
    workerAt(workers, 0).emit("message", checkReply(1));
    expect(calls).toEqual({ restarts: 1, stops: 0 });
    expect(workerAt(workers, 0).terminations).toBe(1);
    expect(workerAt(workers, 1).sent).toEqual([request(1, "/a")]);
    workerAt(workers, 1).emit("message", reply(1));
    await expect(answer).resolves.toEqual(outcome(1));
  });

  it("treats an index answer to a check as a crash", async () => {
    const { host, workers, calls } = setup();
    const answer = host.checkPage(page("a"));
    workerAt(workers, 0).emit("message", reply(1));
    expect(calls).toEqual({ restarts: 1, stops: 0 });
    expect(workerAt(workers, 0).terminations).toBe(1);
    expect(workerAt(workers, 1).sent).toEqual([checkRequest(1, "a")]);
    workerAt(workers, 1).emit("message", checkReply(1));
    await expect(answer).resolves.toEqual(checked(1));
  });

  it("stops after two answers of the wrong kind", async () => {
    const { host, workers, calls } = setup();
    const answer = host.checkPage(page("a"));
    workerAt(workers, 0).emit("message", reply(1));
    workerAt(workers, 1).emit("message", examples.findEvidence.reply);
    await expect(answer).resolves.toEqual(STOPPED);
    expect(calls).toEqual({ restarts: 1, stops: 1 });
  });

  it("sends the same text again after a crash, in order", async () => {
    const { host, workers } = setup();
    const first = host.checkPage(page("a"));
    const second = host.indexFolder("/b");
    const third = host.checkPage(page("c"));
    workerAt(workers, 0).emit("exit", 1);
    expect(workerAt(workers, 1).sent).toStrictEqual([
      checkRequest(1, "a"),
      request(2, "/b"),
      checkRequest(3, "c"),
    ]);
    workerAt(workers, 1).emit("message", checkReply(1));
    workerAt(workers, 1).emit("message", reply(2));
    workerAt(workers, 1).emit("message", checkReply(3));
    await expect(first).resolves.toEqual(checked(1));
    await expect(second).resolves.toEqual(outcome(2));
    await expect(third).resolves.toEqual(checked(3));
  });

  it("is sent again, in order, when sending it fails", () => {
    const { host, workers, calls } = setup();
    void host.indexFolder("/a");
    const running = workerAt(workers, 0);
    running.postMessage = () => {
      throw new Error("cannot clone");
    };
    void host.checkPage(page("b"));
    expect(calls).toEqual({ restarts: 1, stops: 0 });
    expect(running.terminations).toBe(1);
    expect(workerAt(workers, 1).sent).toStrictEqual([
      request(1, "/a"),
      checkRequest(2, "b"),
    ]);
  });

  it("is stopped together with an index request by close", async () => {
    const { host, workers, calls } = setup();
    const answers = [host.indexFolder("/a"), host.checkPage(page("b"))];
    await host.close();
    await expect(Promise.all(answers)).resolves.toEqual([STOPPED, STOPPED]);
    workerAt(workers, 0).emit("message", checkReply(1));
    expect(calls).toEqual({ restarts: 0, stops: 0 });
  });

  it("is stopped by a second crash, and stays stopped", async () => {
    const { host, workers } = setup();
    const unanswered = host.checkPage(page("a"));
    workerAt(workers, 0).emit("exit", 1);
    workerAt(workers, 1).emit("exit", 1);
    await expect(unanswered).resolves.toEqual(STOPPED);
    await expect(host.checkPage(page("b"))).resolves.toEqual(STOPPED);
    expect(workers).toHaveLength(2);
  });

  it("is stopped by close, and after it", async () => {
    const { host, workers } = setup();
    const unanswered = host.checkPage(page("a"));
    await host.close();
    await expect(unanswered).resolves.toEqual(STOPPED);
    await expect(host.checkPage(page("b"))).resolves.toEqual(STOPPED);
    expect(workers).toHaveLength(1);
  });
});

const BLOB = "a".repeat(40);
const wanted = {
  folder: "/docs",
  file: "/docs/a.md",
  subject: { kind: "template", hash: "abc" },
} as const;
const doc = { folder: "/docs", file: "guides/a.md", blob: BLOB };
const pairsWanted = {
  folder: "/docs",
  page: { file: "/docs/a.md", text: "Click Save." },
};

const dismissal = { folder: "/docs", check: "term.sign-in" };
const answered = {
  folder: "/docs",
  pair: "click-select",
  words: ["click", "select"],
  answer: "yes",
} as const;

const saves = {
  dismiss: {
    call: (host: EngineHost) => host.dismiss({ ...dismissal, ...{ more: 1 } }),
    sent: (id: number) => ({ kind: "dismiss", id, ...dismissal }),
    reply: (id: number) => ({
      kind: "dismiss-reply",
      id,
      outcome: { kind: "saved", total: 2, hiddenFrom: 5 },
    }),
  },
  answerPair: {
    call: (host: EngineHost) =>
      host.answerPair({ ...answered, ...{ more: 1 } }),
    sent: (id: number) => ({ kind: "answer", id, ...answered }),
    reply: (id: number) => ({
      kind: "answer-reply",
      id,
      outcome: { kind: "saved", switchedOff: [] },
    }),
  },
  chooseTerm: {
    call: (host: EngineHost) => host.chooseTerm({ ...term, ...{ more: 1 } }),
    sent: (id: number) => ({ kind: "choose-term", id, ...term }),
    reply: (id: number) => ({
      kind: "choose-term-reply",
      id,
      outcome: { kind: "saved" },
    }),
  },
  chooseBranch: {
    call: (host: EngineHost) =>
      host.chooseBranch({ ...chosen, ...{ more: 1 } }),
    sent: (id: number) => ({ kind: "choose-branch", id, ...chosen }),
    reply: (id: number) => ({
      kind: "choose-branch-reply",
      id,
      outcome: { kind: "saved" },
    }),
  },
};
const chosen = { folder: "/docs", branch: "main" };
const term = { folder: "/docs", group: "folder", word: "directory" };
const UNSURE = { kind: "unsure" };

/** A count has no outcome to give back. */
const COUNTED = { kind: "count-reply", id: 1 };

/** One reply of every kind, all for the first request. */
function everyReply(): { readonly kind: string }[] {
  return [
    reply(1),
    checkReply(1),
    ...Object.values(examples).map((example) => example.reply),
    ...Object.values(saves).map((save) => save.reply(1)),
    COUNTED,
  ];
}

const examples = {
  listTerms: {
    call: (host: EngineHost) => host.listTerms("/docs", "folder"),
    sent: { kind: "terms", id: 1, folder: "/docs", group: "folder" },
    reply: {
      kind: "terms-reply",
      id: 1,
      outcome: { kind: "terms", groups: [] },
    },
  },
  clearCache: {
    call: (host: EngineHost) => host.clearCache("/docs"),
    sent: { kind: "clear", id: 1, folder: "/docs" },
    reply: {
      kind: "clear-reply",
      id: 1,
      outcome: { kind: "cleared", had: true },
    },
  },
  findBranches: {
    call: (host: EngineHost) => host.findBranches("/docs"),
    sent: { kind: "branches", id: 1, folder: "/docs" },
    reply: {
      kind: "branches-reply",
      id: 1,
      outcome: { kind: "branches", names: ["main"] },
    },
  },
  findPairs: {
    call: (host: EngineHost) =>
      host.findPairs({ ...pairsWanted, ...{ more: 1 } }),
    sent: { kind: "pairs", id: 1, ...pairsWanted },
    reply: {
      kind: "pairs-reply",
      id: 1,
      outcome: { kind: "found", pairs: [], onPage: [] },
    },
  },
  findEvidence: {
    call: (host: EngineHost) =>
      host.findEvidence({ ...wanted, ...{ more: 1 } }),
    sent: { kind: "evidence", id: 1, ...wanted },
    reply: {
      kind: "evidence-reply",
      id: 1,
      outcome: { kind: "found", examples: [] },
    },
  },
  readExample: {
    call: (host: EngineHost) => host.readExample({ ...doc, ...{ more: 1 } }),
    sent: { kind: "example", id: 1, ...doc },
    reply: {
      kind: "example-reply",
      id: 1,
      outcome: { kind: "read", text: "# A", ownCopy: undefined },
    },
  },
};

describe.each(Object.entries(examples))(
  "%s",
  (_name, { call, sent, reply }) => {
    it("sends its own fields and gives back the answer", async () => {
      const { host, workers } = setup();
      const answer = call(host);
      expect(workerAt(workers, 0).sent).toStrictEqual([sent]);
      workerAt(workers, 0).emit("message", reply);
      await expect(answer).resolves.toStrictEqual(reply.outcome);
    });

    it("is sent again after one crash", async () => {
      const { host, workers, calls } = setup();
      const answer = call(host);
      workerAt(workers, 0).emit("exit", 1);
      expect(workerAt(workers, 1).sent).toStrictEqual([sent]);
      workerAt(workers, 1).emit("message", reply);
      await expect(answer).resolves.toStrictEqual(reply.outcome);
      expect(calls).toEqual({ restarts: 1, stops: 0 });
    });

    it("treats an answer of any other kind as a crash", async () => {
      const others = everyReply().filter((other) => other.kind !== reply.kind);
      expect(others).toHaveLength(12);
      for (const other of others) {
        const { host, workers, calls } = setup();
        const answer = call(host);
        workerAt(workers, 0).emit("message", other);
        expect(calls).toEqual({ restarts: 1, stops: 0 });
        workerAt(workers, 1).emit("message", other);
        await expect(answer).resolves.toEqual(STOPPED);
        expect(calls).toEqual({ restarts: 1, stops: 1 });
      }
    });

    it("is stopped by close, and after it sends nothing", async () => {
      const { host, workers } = setup();
      const unanswered = call(host);
      await host.close();
      await expect(unanswered).resolves.toEqual(STOPPED);
      await expect(call(host)).resolves.toEqual(STOPPED);
      expect(workers).toHaveLength(1);
      expect(workerAt(workers, 0).sent).toHaveLength(1);
    });
  },
);

describe.each(Object.entries(saves))(
  "%s, a save",
  (_name, { call, sent, reply: saved }) => {
    it("sends its own fields and gives back the answer", async () => {
      const { host, workers } = setup();
      const answer = call(host);
      expect(workerAt(workers, 0).sent).toStrictEqual([sent(1)]);
      workerAt(workers, 0).emit("message", saved(1));
      await expect(answer).resolves.toStrictEqual(saved(1).outcome);
    });

    it.each<[string, (worker: FakeWorker) => void]>([
      ["an error", (worker) => worker.emit("error", new Error("x"))],
      ["an exit", (worker) => worker.emit("exit", 0)],
      ["a message error", (worker) => worker.emit("messageerror", 1)],
      ["an unreadable reply", (worker) => worker.emit("message", "nonsense")],
    ])(
      "is unsure after %s, and never sent again",
      async (_event, crashWorker) => {
        const { host, workers, calls } = setup();
        const answer = call(host);
        const check = host.checkPage(page("a"));
        crashWorker(workerAt(workers, 0));
        expect(workerAt(workers, 1).sent).toStrictEqual([checkRequest(2, "a")]);
        await expect(answer).resolves.toStrictEqual(UNSURE);
        workerAt(workers, 1).emit("message", checkReply(2));
        await expect(check).resolves.toEqual(checked(2));
        expect(calls).toEqual({ restarts: 1, stops: 0 });
      },
    );

    it("is unsure after an answer of any other kind", async () => {
      const others = everyReply().filter(
        (other) => other.kind !== saved(1).kind,
      );
      expect(others).toHaveLength(12);
      for (const other of others) {
        const { host, workers, calls } = setup();
        const answer = call(host);
        workerAt(workers, 0).emit("message", other);
        await expect(answer).resolves.toStrictEqual(UNSURE);
        expect(workerAt(workers, 1).sent).toEqual([]);
        expect(calls).toEqual({ restarts: 1, stops: 0 });
      }
    });

    it("is unsure when the second crash takes it", async () => {
      const { host, workers, calls } = setup();
      void host.indexFolder("/a");
      workerAt(workers, 0).emit("exit", 1);
      const answer = call(host);
      expect(workerAt(workers, 1).sent).toStrictEqual([
        request(1, "/a"),
        sent(2),
      ]);
      workerAt(workers, 1).emit("exit", 1);
      await expect(answer).resolves.toStrictEqual(UNSURE);
      expect(calls).toEqual({ restarts: 1, stops: 1 });
    });

    it("goes to the new worker when none could be started", async () => {
      const good = new FakeWorker();
      let starts = 0;
      const { host } = setup({
        startWorker: () => {
          starts += 1;
          if (starts === 1) throw new Error("no thread");
          return good;
        },
      });
      const answer = call(host);
      expect(good.sent).toStrictEqual([sent(1)]);
      good.emit("message", saved(1));
      await expect(answer).resolves.toStrictEqual(saved(1).outcome);
    });

    it("goes to the new worker when sending it fails", async () => {
      const { host, workers } = setup();
      void host.indexFolder("/a");
      workerAt(workers, 0).postMessage = () => {
        throw new Error("cannot clone");
      };
      const answer = call(host);
      expect(workerAt(workers, 1).sent).toStrictEqual([
        request(1, "/a"),
        sent(2),
      ]);
      workerAt(workers, 1).emit("message", saved(2));
      await expect(answer).resolves.toStrictEqual(saved(2).outcome);
    });

    it("is stopped when it could never be sent", async () => {
      const worker = new FakeWorker();
      worker.postMessage = () => {
        throw new Error("cannot clone");
      };
      const { host, calls } = setup({ startWorker: () => worker });
      await expect(call(host)).resolves.toEqual(STOPPED);
      expect(calls).toEqual({ restarts: 1, stops: 1 });
    });

    it("goes to the new worker when onRestart asks for it", async () => {
      let answer: Promise<unknown> | undefined;
      const context = setup({
        onRestart: () => {
          answer = call(context.host);
        },
      });
      void context.host.indexFolder("/a");
      workerAt(context.workers, 0).emit("exit", 1);
      const worker = workerAt(context.workers, 1);
      expect(worker.sent).toStrictEqual([request(1, "/a"), sent(2)]);
      worker.emit("message", saved(2));
      await expect(answer).resolves.toStrictEqual(saved(2).outcome);
    });

    it("is stopped when onRestart asks and no worker starts", async () => {
      let answer: Promise<unknown> | undefined;
      let starts = 0;
      const first = new FakeWorker();
      const context = setup({
        startWorker: () => {
          starts += 1;
          if (starts > 1) throw new Error("no thread");
          return first;
        },
        onRestart: () => {
          answer = call(context.host);
        },
      });
      void context.host.indexFolder("/a");
      first.emit("exit", 1);
      await expect(answer).resolves.toEqual(STOPPED);
    });

    it("stays unsure when onRestart closes the host", async () => {
      const context = setup({
        onRestart: () => {
          void context.host.close();
        },
      });
      const answer = call(context.host);
      workerAt(context.workers, 0).emit("exit", 1);
      await expect(answer).resolves.toStrictEqual(UNSURE);
    });

    it("is stopped by close, and after it sends nothing", async () => {
      const { host, workers } = setup();
      const unanswered = call(host);
      await host.close();
      await expect(unanswered).resolves.toEqual(STOPPED);
      await expect(call(host)).resolves.toEqual(STOPPED);
      expect(workerAt(workers, 0).sent).toHaveLength(1);
    });
  },
);

describe("how far an indexing has got", () => {
  const step = (id: number, done: number) => ({
    kind: "index-progress",
    id,
    done,
    total: 9,
  });

  it("is passed on while the request stays open", async () => {
    const { host, workers } = setup();
    const seen: number[] = [];
    const answer = host.indexFolder("/a", ({ done }) => seen.push(done));
    workerAt(workers, 0).emit("message", step(1, 0));
    workerAt(workers, 0).emit("message", step(1, 9));
    workerAt(workers, 0).emit("message", reply(1));
    workerAt(workers, 0).emit("message", step(1, 9));
    await expect(answer).resolves.toEqual(outcome(1));
    expect(seen).toEqual([0, 9]);
  });

  it("is dropped for an id that waits for nothing", () => {
    const { host, workers, calls } = setup();
    const seen: unknown[] = [];
    void host.indexFolder("/a", (progress) => seen.push(progress));
    workerAt(workers, 0).emit("message", step(7, 1));
    expect(seen).toEqual([]);
    expect(calls).toEqual({ restarts: 0, stops: 0 });
  });

  it("is a fault for a request of another kind", () => {
    const { host, workers, calls } = setup();
    void host.checkPage(page("a"));
    workerAt(workers, 0).emit("message", step(1, 1));
    expect(calls).toEqual({ restarts: 1, stops: 0 });
  });

  it("starts over when the request is sent again after a crash", async () => {
    const { host, workers } = setup();
    const seen: number[] = [];
    const answer = host.indexFolder("/a", ({ done }) => seen.push(done));
    workerAt(workers, 0).emit("message", step(1, 4));
    workerAt(workers, 0).emit("exit", 1);
    expect(workerAt(workers, 1).sent).toStrictEqual([request(1, "/a")]);
    workerAt(workers, 1).emit("message", step(1, 0));
    workerAt(workers, 1).emit("message", reply(1));
    await answer;
    expect(seen).toEqual([4, 0]);
  });

  it("does no harm when the callback throws", async () => {
    const { host, workers, calls } = setup();
    const answer = host.indexFolder("/a", () => {
      throw new Error("x");
    });
    workerAt(workers, 0).emit("message", step(1, 1));
    workerAt(workers, 0).emit("message", reply(1));
    await expect(answer).resolves.toEqual(outcome(1));
    expect(calls).toEqual({ restarts: 0, stops: 0 });
  });

  it("is taken without a callback", async () => {
    const { host, workers, calls } = setup();
    const answer = host.indexFolder("/a");
    workerAt(workers, 0).emit("message", step(1, 1));
    workerAt(workers, 0).emit("message", reply(1));
    await expect(answer).resolves.toEqual(outcome(1));
    expect(calls).toEqual({ restarts: 0, stops: 0 });
  });
});

describe("counting fixes", () => {
  const preview = { folder: "/docs", event: { kind: "preview" } } as const;
  const counted = (id: number) => ({ kind: "count-reply", id });

  it("sends the event, and resolves once it is answered", async () => {
    const { host, workers } = setup();
    const answer = host.countFixes({ ...preview, ...{ more: 1 } });
    expect(workerAt(workers, 0).sent).toStrictEqual([
      { kind: "count", id: 1, ...preview },
    ]);
    workerAt(workers, 0).emit("message", counted(1));
    await expect(answer).resolves.toBeUndefined();
  });

  it("is not sent again after a crash, and still resolves", async () => {
    const { host, workers } = setup();
    const answer = host.countFixes(preview);
    workerAt(workers, 0).emit("exit", 1);
    expect(workerAt(workers, 1).sent).toEqual([]);
    await expect(answer).resolves.toBeUndefined();
  });

  it("treats an answer of another kind as a crash", async () => {
    const { host, workers, calls } = setup();
    const answer = host.countFixes(preview);
    workerAt(workers, 0).emit("message", reply(1));
    await expect(answer).resolves.toBeUndefined();
    expect(calls).toEqual({ restarts: 1, stops: 0 });
  });

  it("resolves once the host is closed", async () => {
    const { host } = setup();
    const unanswered = host.countFixes(preview);
    await host.close();
    await expect(unanswered).resolves.toBeUndefined();
    await expect(host.countFixes(preview)).resolves.toBeUndefined();
  });

  it("cuts the checks to the most one save counts", () => {
    const { host, workers } = setup();
    const checks = new Array<string>(MAX_COUNTED_CHECKS + 5).fill("term.a");
    void host.countFixes({
      folder: "/docs",
      event: { kind: "saved", checks },
    });
    const [sent] = workerAt(workers, 0).sent;
    expect(parseRequest(sent)).toMatchObject({
      event: { checks: { length: MAX_COUNTED_CHECKS } },
    });
  });
});

// Answers every request with 7 docs.
const ANSWERS = `
const { parentPort } = require("node:worker_threads");
parentPort.on("message", ({ id }) => {
  parentPort.postMessage({ kind: "index-reply", id, outcome: { kind: "indexed", docs: 7, conventions: 0, ms: 1, tooFewDocs: undefined, shallow: false } });
});
`;

/** A worker body that runs `statements` when the first message arrives. */
const onMessage = (statements: string): string => `
const { parentPort } = require("node:worker_threads");
parentPort.once("message", () => { ${statements} });
`;

describe("with real worker threads", () => {
  const hosts: EngineHost[] = [];
  afterEach(async () => {
    await Promise.all(hosts.splice(0).map((host) => host.close()));
  });

  /** Starts the bodies in turn; the last one is used again after that. */
  function real(bodies: readonly string[], resourceLimits?: ResourceLimits) {
    const calls = { restarts: vi.fn(), stops: vi.fn() };
    let starts = 0;
    const host = createEngineHost({
      startWorker: () => {
        const body = bodies[Math.min(starts, bodies.length - 1)] ?? ANSWERS;
        starts += 1;
        return new Worker(body, {
          eval: true,
          ...(resourceLimits && { resourceLimits }),
        });
      },
      onRestart: calls.restarts,
      onStopped: calls.stops,
    });
    hosts.push(host);
    return { host, calls };
  }

  it("gets an answer", async () => {
    const { host, calls } = real([ANSWERS]);
    await expect(host.indexFolder("/a")).resolves.toEqual(outcome(7));
    expect(calls.restarts).not.toHaveBeenCalled();
  });

  it("does not send a save again after the worker crashed", async () => {
    const crash = onMessage(`throw new Error("first");`);
    const { host, calls } = real([crash, ANSWERS]);
    await expect(host.dismiss(dismissal)).resolves.toStrictEqual(UNSURE);
    // The new worker answers docs only, so a resent save would restart it.
    await expect(host.indexFolder("/a")).resolves.toEqual(outcome(7));
    expect(calls.restarts).toHaveBeenCalledTimes(1);
    expect(calls.stops).not.toHaveBeenCalled();
  });

  it("answers after a crash on the first message", async () => {
    const crash = onMessage(`throw new Error("first");`);
    const { host, calls } = real([crash, ANSWERS]);
    await expect(host.indexFolder("/a")).resolves.toEqual(outcome(7));
    expect(calls.restarts).toHaveBeenCalledTimes(1);
    expect(calls.stops).not.toHaveBeenCalled();
  });

  it.each([
    ["a thrown error", onMessage(`throw new Error("boom");`)],
    ["process.exit(0)", onMessage(`process.exit(0);`)],
  ])("stops after two crashes from %s", async (_name, body) => {
    const { host, calls } = real([body]);
    await expect(host.indexFolder("/a")).resolves.toEqual(STOPPED);
    expect(calls.restarts).toHaveBeenCalledTimes(1);
    expect(calls.stops).toHaveBeenCalledTimes(1);
  });

  it("survives a worker that runs out of memory", async () => {
    const hog = onMessage(
      `const held = []; for (;;) held.push(new Array(100000).fill(1.5));`,
    );
    const { host, calls } = real([hog, ANSWERS], {
      maxOldGenerationSizeMb: 32,
    });
    await expect(host.indexFolder("/a")).resolves.toEqual(outcome(7));
    expect(calls.restarts).toHaveBeenCalledTimes(1);
  });
});
