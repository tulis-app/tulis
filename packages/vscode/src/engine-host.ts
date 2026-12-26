// The starter's side of the background worker: starts it, sends it requests,
// starts it once more if it crashes, and stops it. A new worker is sent what
// was not answered, except a save the lost worker may already have done.
import {
  parseReply,
  type CheckOutcome,
  type CheckRequest,
  type ClearOutcome,
  type ClearRequest,
  type EngineReply,
  type EngineRequest,
  type EvidenceOutcome,
  type EvidenceRequest,
  type ExampleOutcome,
  type ExampleRequest,
  type IndexOutcome,
  type IndexRequest,
} from "./worker/messages.js";
import {
  MAX_COUNTED_CHECKS,
  type CountEvent,
  type CountRequest,
} from "./worker/count-messages.js";
import type { ReportOutcome, ReportRequest } from "./worker/report-messages.js";
import type { Progress } from "./worker/progress-throttle.js";
import type {
  AnswerOutcome,
  AnswerRequest,
  BranchesOutcome,
  BranchesRequest,
  ChooseBranchOutcome,
  ChooseBranchRequest,
  ChooseTermOutcome,
  ChooseTermRequest,
  DismissOutcome,
  DismissRequest,
  PairsOutcome,
  PairsRequest,
  TermsOutcome,
  TermsRequest,
} from "./worker/team-messages.js";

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
/** The worker crashed before it answered, so the save may or may not be done. */
export type Unsure = { readonly kind: "unsure" };
export type HostOutcome = IndexOutcome | Stopped;
export type HostCheckOutcome = CheckOutcome | Stopped;

/** The text of one open page, saved or not; both paths are absolute. */
export interface PageToCheck {
  readonly folder: string;
  readonly file: string;
  readonly text: string;
  /** False for a check Tulis started by itself. */
  readonly count: boolean;
  /** True to flag the whole page. */
  readonly whole: boolean;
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

/** A preview of a page's fixes, or a save of them, for the local stats. */
export interface FixesToCount {
  readonly folder: string;
  readonly event: CountEvent;
}

export type DismissalToSave = Pick<DismissRequest, "folder" | "check">;
export type PairsToFind = Pick<PairsRequest, "folder" | "page">;
export type AnswerToSave = Pick<
  AnswerRequest,
  "folder" | "pair" | "words" | "answer"
>;

export type BranchToChoose = Pick<ChooseBranchRequest, "folder" | "branch">;

export type TermToChoose = Pick<ChooseTermRequest, "folder" | "group" | "word">;

export interface EngineHost {
  /** `onProgress` starts over when the request is sent again after a crash. */
  indexFolder(
    folder: string,
    onProgress?: (progress: Progress) => void,
  ): Promise<HostOutcome>;
  checkPage(page: PageToCheck): Promise<HostCheckOutcome>;
  /** Safe to repeat, as `clearCache` is. */
  buildReport(folder: string): Promise<ReportOutcome | Stopped>;
  /** Safe to repeat, so it is sent again after a crash. */
  clearCache(folder: string): Promise<ClearOutcome | Stopped>;
  findEvidence(wanted: EvidenceToFind): Promise<EvidenceOutcome | Stopped>;
  readExample(example: ExampleToRead): Promise<ExampleOutcome | Stopped>;
  /** Sent to a worker at most once, as `answerPair` is. */
  dismiss(wanted: DismissalToSave): Promise<DismissOutcome | Stopped | Unsure>;
  findPairs(wanted: PairsToFind): Promise<PairsOutcome | Stopped>;
  answerPair(wanted: AnswerToSave): Promise<AnswerOutcome | Stopped | Unsure>;
  listTerms(folder: string, group?: string): Promise<TermsOutcome | Stopped>;
  /** Sent to a worker at most once, as `answerPair` is. */
  chooseTerm(
    wanted: TermToChoose,
  ): Promise<ChooseTermOutcome | Stopped | Unsure>;
  findBranches(folder: string): Promise<BranchesOutcome | Stopped>;
  /** Sent to a worker at most once, as `answerPair` is. */
  chooseBranch(
    wanted: BranchToChoose,
  ): Promise<ChooseBranchOutcome | Stopped | Unsure>;
  /** Sent to a worker at most once. Resolves whether it was counted or not. */
  countFixes(wanted: FixesToCount): Promise<void>;
  close(): Promise<void>;
}

/** How one unanswered request is finished. */
interface Settler {
  /** False when the reply is not the kind this request asks for. */
  readonly settle: (reply: EngineReply) => boolean;
  readonly stop: () => void;
  /** Only a save has one: it must not run twice. */
  readonly unsure: (() => void) | undefined;
  /** Only an indexing has one. */
  readonly progress: ((progress: Progress) => void) | undefined;
}

interface Waiting extends Settler {
  readonly request: EngineRequest;
  /** True once a worker has been handed the request. */
  handed: boolean;
}

const STOPPED: Stopped = { kind: "stopped" };
const UNSURE: Unsure = { kind: "unsure" };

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

  /** The lost worker may have done these saves, so they are not sent again. */
  function settleHandedSaves(): void {
    for (const [id, { handed, unsure }] of waiting) {
      if (!handed || unsure === undefined) continue;
      unsure();
      waiting.delete(id);
    }
  }

  function send(target: EngineWorker, entry: Waiting): void {
    // Set first, so that a crash during the send can't send a save twice.
    entry.handed = true;
    try {
      target.postMessage(entry.request);
    } catch {
      entry.handed = false;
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
    if (reply.kind === "index-progress") {
      // Only an indexing is told how far it has got.
      if (entry.request.kind !== "index") {
        crashed(source);
        return;
      }
      const { done, total } = reply;
      notify(() => {
        entry.progress?.({ done, total });
      });
      return;
    }
    // The wrong kind of answer is a fault of the worker.
    if (!entry.settle(reply)) {
      crashed(source);
      return;
    }
    waiting.delete(reply.id);
  }

  /** Starts a worker and sends it every request that is still waiting. */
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
    for (const entry of [...waiting.values()]) {
      // A failed send replaces the worker, and the new one got what waited.
      if (worker !== started) return;
      send(started, entry);
    }
  }

  /** `source` is undefined when a worker could not be started at all. */
  function crashed(source: EngineWorker | undefined): void {
    // One crash can raise several events; only the first one counts.
    if (isOff() || source !== worker) return;
    worker = undefined;
    if (source !== undefined) void terminate(source);
    crashes += 1;
    // Before the callbacks, which can make saves of their own.
    settleHandedSaves();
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
    const entry: Waiting = { request, handed: false, ...settler };
    waiting.set(request.id, entry);
    if (worker === undefined) start();
    else send(worker, entry);
  }

  /**
   * The answer to one request, or "stopped". `outcomeOf` gives undefined for a
   * reply of the wrong kind. A save gives `lost`, its answer when the worker
   * that had it crashed.
   */
  function outcomeFor<T, L = never>(
    request: EngineRequest,
    outcomeOf: (reply: EngineReply) => T | undefined,
    lost?: L,
    progress?: (progress: Progress) => void,
  ): Promise<T | L | Stopped> {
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
        progress,
        unsure:
          lost === undefined
            ? undefined
            : () => {
                resolve(lost);
              },
      });
    });
  }

  return {
    indexFolder(folder, onProgress) {
      const request: IndexRequest = { kind: "index", id: nextId++, folder };
      return outcomeFor<IndexOutcome>(
        request,
        (reply) => (reply.kind === "index-reply" ? reply.outcome : undefined),
        undefined,
        onProgress,
      );
    },
    buildReport(folder) {
      const request: ReportRequest = { kind: "report", id: nextId++, folder };
      return outcomeFor(request, (reply) =>
        reply.kind === "report-reply" ? reply.outcome : undefined,
      );
    },
    clearCache(folder) {
      const request: ClearRequest = { kind: "clear", id: nextId++, folder };
      return outcomeFor(request, (reply) =>
        reply.kind === "clear-reply" ? reply.outcome : undefined,
      );
    },
    checkPage({ folder, file, text, count, whole }) {
      const request: CheckRequest = {
        kind: "check",
        id: nextId++,
        folder,
        file,
        text,
        count,
        whole,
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
    dismiss({ folder, check }) {
      const request: DismissRequest = {
        kind: "dismiss",
        id: nextId++,
        folder,
        check,
      };
      return outcomeFor(
        request,
        (reply) => (reply.kind === "dismiss-reply" ? reply.outcome : undefined),
        UNSURE,
      );
    },
    findPairs({ folder, page }) {
      const request: PairsRequest = {
        kind: "pairs",
        id: nextId++,
        folder,
        page,
      };
      return outcomeFor(request, (reply) =>
        reply.kind === "pairs-reply" ? reply.outcome : undefined,
      );
    },
    answerPair({ folder, pair, words, answer }) {
      const request: AnswerRequest = {
        kind: "answer",
        id: nextId++,
        folder,
        pair,
        words,
        answer,
      };
      return outcomeFor(
        request,
        (reply) => (reply.kind === "answer-reply" ? reply.outcome : undefined),
        UNSURE,
      );
    },
    listTerms(folder, group) {
      const request: TermsRequest = {
        kind: "terms",
        id: nextId++,
        folder,
        group,
      };
      return outcomeFor(request, (reply) =>
        reply.kind === "terms-reply" ? reply.outcome : undefined,
      );
    },
    chooseTerm({ folder, group, word }) {
      const request: ChooseTermRequest = {
        kind: "choose-term",
        id: nextId++,
        folder,
        group,
        word,
      };
      return outcomeFor(
        request,
        (reply) =>
          reply.kind === "choose-term-reply" ? reply.outcome : undefined,
        UNSURE,
      );
    },
    findBranches(folder) {
      const request: BranchesRequest = {
        kind: "branches",
        id: nextId++,
        folder,
      };
      return outcomeFor(request, (reply) =>
        reply.kind === "branches-reply" ? reply.outcome : undefined,
      );
    },
    chooseBranch({ folder, branch }) {
      const request: ChooseBranchRequest = {
        kind: "choose-branch",
        id: nextId++,
        folder,
        branch,
      };
      return outcomeFor(
        request,
        (reply) =>
          reply.kind === "choose-branch-reply" ? reply.outcome : undefined,
        UNSURE,
      );
    },
    async countFixes({ folder, event }) {
      const request: CountRequest = {
        kind: "count",
        id: nextId++,
        folder,
        // Cut here, so that a huge page is never refused.
        event:
          event.kind === "preview"
            ? event
            : {
                kind: event.kind,
                checks: event.checks.slice(0, MAX_COUNTED_CHECKS),
              },
      };
      await outcomeFor(
        request,
        (reply) => (reply.kind === "count-reply" ? reply : undefined),
        UNSURE,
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
