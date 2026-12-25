// The starter's side of the background worker: starts it, sends it requests,
// starts it once more if it crashes, and stops it.
import {
  parseReply,
  type CheckOutcome,
  type CheckRequest,
  type EngineReply,
  type EngineRequest,
  type IndexOutcome,
  type IndexRequest,
} from "./worker/messages.js";

/** What the host needs of a worker thread; a node:worker_threads Worker fits. */
export interface EngineWorker {
  on(event: string, listener: (value: unknown) => void): unknown;
  postMessage(value: unknown): void;
  terminate(): Promise<number>;
}

export interface EngineHostOptions {
  readonly startWorker: () => EngineWorker;
  /** Called when the worker crashed and a new one is starting. */
  readonly onRestart: () => void;
  /** Called once, when it crashed a second time and stays off. */
  readonly onStopped: () => void;
}

export type Stopped = { readonly kind: "stopped" };
export type HostOutcome = IndexOutcome | Stopped;
export type HostCheckOutcome = CheckOutcome | Stopped;

/** The text of one open page, saved or not; both paths are absolute. */
export interface PageToCheck {
  readonly folder: string;
  readonly file: string;
  readonly text: string;
  /** False for a check Tulis started by itself. */
  readonly count: boolean;
}

export interface EngineHost {
  indexFolder(folder: string): Promise<HostOutcome>;
  checkPage(page: PageToCheck): Promise<HostCheckOutcome>;
  close(): Promise<void>;
}

/** How one unanswered request is finished. */
interface Settler {
  /** False when the reply is not the kind this request asks for. */
  readonly settle: (reply: EngineReply) => boolean;
  readonly stop: () => void;
}

interface Waiting extends Settler {
  readonly request: EngineRequest;
}

const STOPPED: Stopped = { kind: "stopped" };

async function terminate(worker: EngineWorker): Promise<void> {
  try {
    await worker.terminate();
  } catch {
    // The worker is being thrown away, so there is nothing left to do with it.
  }
}

function notify(callback: () => void): void {
  try {
    callback();
  } catch {
    // A failing callback must not stop the restart or leave requests waiting.
  }
}

export function createEngineHost(options: EngineHostOptions): EngineHost {
  // Unanswered requests. A Map keeps them in the order they were made.
  const waiting = new Map<number, Waiting>();
  let worker: EngineWorker | undefined;
  let nextId = 1;
  let crashes = 0;
  // True once closed or crashed twice: nothing starts after that.
  let off = false;
  let closing: Promise<void> | undefined;

  // Functions, because a callback can change both while another one runs.
  function isOff(): boolean {
    return off;
  }

  function needsWorker(): boolean {
    return !off && worker === undefined;
  }

  function settleAll(): void {
    for (const { stop } of waiting.values()) stop();
    waiting.clear();
  }

  function send(target: EngineWorker, request: EngineRequest): void {
    try {
      target.postMessage(request);
    } catch {
      crashed(target);
    }
  }

  function receive(source: EngineWorker, value: unknown): void {
    if (source !== worker) return;
    const reply = parseReply(value);
    if (reply === undefined) {
      crashed(source);
      return;
    }
    const entry = waiting.get(reply.id);
    // An unknown id can be a late answer, so it is dropped.
    if (entry === undefined) return;
    // The wrong kind of answer is a fault of the worker.
    if (!entry.settle(reply)) {
      crashed(source);
      return;
    }
    waiting.delete(reply.id);
  }

  /** Starts a worker and sends it every unanswered request. */
  function start(): void {
    let started: EngineWorker;
    try {
      started = options.startWorker();
    } catch {
      crashed(undefined);
      return;
    }
    worker = started;
    started.on("message", (value: unknown) => {
      receive(started, value);
    });
    for (const event of ["error", "messageerror", "exit"]) {
      started.on(event, () => {
        crashed(started);
      });
    }
    for (const { request } of [...waiting.values()]) {
      // A failed send replaces the worker, and the new one got them all.
      if (worker !== started) return;
      send(started, request);
    }
  }

  /** `source` is undefined when a worker could not be started at all. */
  function crashed(source: EngineWorker | undefined): void {
    // One crash can raise several events; only the first one counts.
    if (isOff() || source !== worker) return;
    worker = undefined;
    if (source !== undefined) void terminate(source);
    crashes += 1;
    if (crashes === 1) {
      notify(options.onRestart);
      // The callback may have closed the host, or made a request that has
      // already started the new worker.
      if (needsWorker()) start();
    } else {
      off = true;
      settleAll();
      notify(options.onStopped);
    }
  }

  /** Keeps the request until it is answered, and sends it. */
  function ask(request: EngineRequest, settler: Settler): void {
    waiting.set(request.id, { request, ...settler });
    if (worker === undefined) start();
    else send(worker, request);
  }

  return {
    indexFolder(folder) {
      if (isOff()) return Promise.resolve(STOPPED);
      const request: IndexRequest = { kind: "index", id: nextId++, folder };
      return new Promise((resolve) => {
        ask(request, {
          settle(reply) {
            if (reply.kind !== "index-reply") return false;
            resolve(reply.outcome);
            return true;
          },
          stop() {
            resolve(STOPPED);
          },
        });
      });
    },
    checkPage({ folder, file, text, count }) {
      if (isOff()) return Promise.resolve(STOPPED);
      const id = nextId++;
      const request: CheckRequest = {
        kind: "check",
        id,
        folder,
        file,
        text,
        count,
      };
      return new Promise((resolve) => {
        ask(request, {
          settle(reply) {
            if (reply.kind !== "check-reply") return false;
            resolve(reply.outcome);
            return true;
          },
          stop() {
            resolve(STOPPED);
          },
        });
      });
    },
    close() {
      if (closing === undefined) {
        off = true;
        const current = worker;
        worker = undefined;
        settleAll();
        closing =
          current === undefined ? Promise.resolve() : terminate(current);
      }
      return closing;
    },
  };
}
