// The starter's side of the background worker: starts it, sends it requests,
// starts it once more if it crashes, and stops it.
import {
  parseReply,
  type CheckOutcome,
  type CheckRequest,
  type EngineReply,
  type EngineRequest,
  type EvidenceOutcome,
  type EvidenceRequest,
  type ExampleOutcome,
  type ExampleRequest,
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

/** One flag's house style, on the page at `file`; both paths are absolute. */
export interface EvidenceToFind {
  readonly folder: string;
  readonly file: string;
  readonly subject: EvidenceRequest["subject"];
}

/** The doc an example is from: `file` is its path from the repo's root. */
export interface ExampleToRead {
  readonly folder: string;
  readonly file: string;
  readonly blob: string;
}

export interface EngineHost {
  indexFolder(folder: string): Promise<HostOutcome>;
  checkPage(page: PageToCheck): Promise<HostCheckOutcome>;
  findEvidence(wanted: EvidenceToFind): Promise<EvidenceOutcome | Stopped>;
  readExample(example: ExampleToRead): Promise<ExampleOutcome | Stopped>;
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

  /**
   * The answer to one request, or "stopped". `outcomeOf` gives undefined for a
   * reply of the wrong kind.
   */
  function outcomeFor<T>(
    request: EngineRequest,
    outcomeOf: (reply: EngineReply) => T | undefined,
  ): Promise<T | Stopped> {
    if (isOff()) return Promise.resolve(STOPPED);
    return new Promise((resolve) => {
      ask(request, {
        settle(reply) {
          const outcome = outcomeOf(reply);
          if (outcome === undefined) return false;
          resolve(outcome);
          return true;
        },
        stop() {
          resolve(STOPPED);
        },
      });
    });
  }

  return {
    indexFolder(folder) {
      const request: IndexRequest = { kind: "index", id: nextId++, folder };
      return outcomeFor(request, (reply) =>
        reply.kind === "index-reply" ? reply.outcome : undefined,
      );
    },
    checkPage({ folder, file, text, count }) {
      const request: CheckRequest = {
        kind: "check",
        id: nextId++,
        folder,
        file,
        text,
        count,
      };
      return outcomeFor(request, (reply) =>
        reply.kind === "check-reply" ? reply.outcome : undefined,
      );
    },
    findEvidence({ folder, file, subject }) {
      const request: EvidenceRequest = {
        kind: "evidence",
        id: nextId++,
        folder,
        file,
        subject,
      };
      return outcomeFor(request, (reply) =>
        reply.kind === "evidence-reply" ? reply.outcome : undefined,
      );
    },
    readExample({ folder, file, blob }) {
      const request: ExampleRequest = {
        kind: "example",
        id: nextId++,
        folder,
        file,
        blob,
      };
      return outcomeFor(request, (reply) =>
        reply.kind === "example-reply" ? reply.outcome : undefined,
      );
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
