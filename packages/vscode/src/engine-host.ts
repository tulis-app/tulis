// The starter's side of the background worker: starts it, sends it requests,
// starts it once more if it crashes, and stops it.
import {
  parseReply,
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

export type HostOutcome = IndexOutcome | { readonly kind: "stopped" };

export interface EngineHost {
  indexFolder(folder: string): Promise<HostOutcome>;
  close(): Promise<void>;
}

interface Waiting {
  readonly request: IndexRequest;
  readonly settle: (outcome: HostOutcome) => void;
}

const STOPPED: HostOutcome = { kind: "stopped" };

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
    for (const { settle } of waiting.values()) settle(STOPPED);
    waiting.clear();
  }

  function send(target: EngineWorker, request: IndexRequest): void {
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
    // An unknown id can be a late answer, so it is dropped.
    waiting.get(reply.id)?.settle(reply.outcome);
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

  return {
    indexFolder(folder) {
      if (isOff()) return Promise.resolve(STOPPED);
      const request: IndexRequest = { kind: "index", id: nextId++, folder };
      return new Promise((settle) => {
        waiting.set(request.id, { request, settle });
        if (worker === undefined) start();
        else send(worker, request);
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
