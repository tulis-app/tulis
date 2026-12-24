import { isPartialClone } from "./clone-kind.js";
import {
  GitCommandError,
  type GitExit,
  type GitProcess,
  type GitRunner,
} from "./git-runner.js";
import { checkObjectId } from "./ref-name.js";

export const DEFAULT_MAX_BLOB_BYTES = 1024 * 1024;
export const DEFAULT_READ_TIMEOUT_MS = 30_000;

const MAX_HEADER_BYTES = 1024;
const LF = 0x0a;
/** git's exit code when it dies, as it can on an object it may not download. */
const GIT_FATAL_EXIT = 128;

export interface BlobReaderOptions {
  /** Content larger than this is skipped ("too-large"). Integer, 0 or more. Default DEFAULT_MAX_BLOB_BYTES. */
  readonly maxBlobBytes?: number;
  /** Longest time to wait with no output from git while reads are pending. Integer, 1 or more. Default DEFAULT_READ_TIMEOUT_MS. */
  readonly timeoutMs?: number;
}

export type BlobResult =
  | {
      readonly kind: "content";
      readonly blobId: string;
      readonly size: number;
      readonly content: Buffer;
    }
  | {
      readonly kind: "too-large";
      readonly blobId: string;
      readonly size: number;
    }
  | { readonly kind: "missing"; readonly blobId: string };

export interface BlobReader {
  /** Reads one blob. Rejects with Error for an ID that isn't a full object ID (nothing is sent to git), an object that isn't a blob, or after close(); with GitCommandError on timeout ("timeout") or if git exits early ("exit", or "spawn" if it never started). */
  read(blobId: string): Promise<BlobResult>;
  /** Ends git's input, lets git answer reads already sent, then waits for it to exit (stopping it if it takes longer than timeoutMs). Safe to call more than once. */
  close(): Promise<void>;
}

interface Request {
  readonly id: string;
  readonly resolve: (result: BlobResult) => void;
  readonly reject: (error: Error) => void;
}

type Phase =
  | { readonly name: "header"; readonly bytes: Buffer }
  | {
      readonly name: "body";
      remaining: number;
      /** undefined means the content is thrown away as it streams. */
      readonly chunks: Buffer[] | undefined;
      readonly finish: () => void;
    }
  | { readonly name: "terminator"; readonly finish: () => void };

const OBJECT_HEADER =
  /^([0-9a-f]{40}|[0-9a-f]{64}) (blob|tree|commit|tag) (\d+)$/;
const MISSING_HEADER = /^([0-9a-f]{40}|[0-9a-f]{64}) missing$/;

function checkOptions(maxBlobBytes: number, timeoutMs: number): void {
  if (!Number.isSafeInteger(maxBlobBytes) || maxBlobBytes < 0) {
    throw new Error("maxBlobBytes must be an integer of 0 or more");
  }
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1) {
    throw new Error("timeoutMs must be an integer of 1 or more");
  }
}

function exitError(exit: GitExit): Error {
  if (exit.startError !== undefined) {
    return exit.startError;
  }
  const code = exit.exitCode === null ? "none" : String(exit.exitCode);
  return new GitCommandError(
    "cat-file",
    "exit",
    `git cat-file stopped (exit code ${code}) before all reads were answered.`,
    {
      ...(exit.exitCode === null ? {} : { exitCode: exit.exitCode }),
      stderr: exit.stderr,
    },
  );
}

/**
 * Starts git cat-file --batch through runner.start(). Throws Error on bad
 * options.
 *
 * Some git versions, asked for an object a partial clone does not have, try to
 * download it even when told not to. Tulis blocks the download, so git exits
 * with an error instead of answering "missing". The reader then answers that
 * read as missing, starts git again and sends the other pending reads again.
 */
export function openBlobReader(
  runner: GitRunner,
  options?: BlobReaderOptions,
): BlobReader {
  const maxBlobBytes = options?.maxBlobBytes ?? DEFAULT_MAX_BLOB_BYTES;
  const timeoutMs = options?.timeoutMs ?? DEFAULT_READ_TIMEOUT_MS;
  checkOptions(maxBlobBytes, timeoutMs);

  let proc: GitProcess;
  const pending: Request[] = [];
  let phase: Phase = { name: "header", bytes: Buffer.alloc(0) };
  let broken: Error | undefined;
  let closed = false;
  let closePromise: Promise<void> | undefined;
  let timer: NodeJS.Timeout | undefined;
  let closeTimer: NodeJS.Timeout | undefined;
  /** Asked at most once. */
  let partialCheck: Promise<boolean> | undefined;
  /** True from the moment git has exited until a new git takes its place. */
  let restarting = false;

  function isBroken(): boolean {
    return broken !== undefined;
  }

  function clearTimer(): void {
    if (timer !== undefined) {
      clearTimeout(timer);
      timer = undefined;
    }
  }

  /** Marks the reader broken, stops git and rejects every pending read. */
  function fail(error: Error): void {
    if (broken !== undefined) {
      return;
    }
    broken = error;
    clearTimer();
    proc.stop();
    for (const request of pending.splice(0)) {
      request.reject(error);
    }
  }

  function armTimer(): void {
    clearTimer();
    if (pending.length === 0 || broken !== undefined || restarting) {
      return;
    }
    timer = setTimeout(() => {
      fail(
        new GitCommandError(
          "cat-file",
          "timeout",
          `git cat-file gave no output for ${String(timeoutMs)} ms and was stopped.`,
        ),
      );
    }, timeoutMs);
  }

  function takeRequest(): Request {
    const request = pending.shift();
    if (request === undefined) {
      throw new Error("No pending read");
    }
    return request;
  }

  function startHeader(): void {
    phase = { name: "header", bytes: Buffer.alloc(0) };
  }

  function handleHeader(line: string): void {
    const request = pending[0];
    if (request === undefined) {
      fail(new Error("git cat-file sent output that no read asked for"));
      return;
    }
    const missing = MISSING_HEADER.exec(line);
    if (missing !== null) {
      if (missing[1] !== request.id) {
        fail(new Error("git cat-file answered for a different object"));
        return;
      }
      takeRequest().resolve({ kind: "missing", blobId: request.id });
      startHeader();
      return;
    }
    const match = OBJECT_HEADER.exec(line);
    if (match === null) {
      fail(new Error("git cat-file sent a header in an unknown format"));
      return;
    }
    const [, id = "", type = "", sizeText = ""] = match;
    const size = Number(sizeText);
    if (id !== request.id) {
      fail(new Error("git cat-file answered for a different object"));
      return;
    }
    if (!Number.isSafeInteger(size)) {
      fail(new Error("git cat-file sent an invalid object size"));
      return;
    }
    let chunks: Buffer[] | undefined;
    let finish: () => void;
    if (type !== "blob") {
      finish = () => {
        takeRequest().reject(
          new Error(`Object ${id} is a ${type}, not a blob`),
        );
      };
    } else if (size > maxBlobBytes) {
      finish = () => {
        takeRequest().resolve({ kind: "too-large", blobId: id, size });
      };
    } else {
      const collected: Buffer[] = [];
      chunks = collected;
      finish = () => {
        takeRequest().resolve({
          kind: "content",
          blobId: id,
          size,
          content: Buffer.concat(collected),
        });
      };
    }
    phase = { name: "body", remaining: size, chunks, finish };
    if (size === 0) {
      phase = { name: "terminator", finish };
    }
  }

  function onData(chunk: Buffer): void {
    if (isBroken()) {
      return;
    }
    armTimer();
    let offset = 0;
    while (offset < chunk.length) {
      if (pending.length === 0) {
        fail(new Error("git cat-file sent output that no read asked for"));
        return;
      }
      const current = phase;
      if (current.name === "header") {
        const lf = chunk.indexOf(LF, offset);
        const end = lf === -1 ? chunk.length : lf;
        const part = chunk.subarray(offset, end);
        if (current.bytes.length + part.length > MAX_HEADER_BYTES) {
          fail(new Error("git cat-file sent a header that is too long"));
          return;
        }
        const bytes = Buffer.concat([current.bytes, part]);
        if (lf === -1) {
          phase = { name: "header", bytes };
          return;
        }
        offset = lf + 1;
        handleHeader(bytes.toString("latin1"));
      } else if (current.name === "body") {
        const take = Math.min(current.remaining, chunk.length - offset);
        current.chunks?.push(chunk.subarray(offset, offset + take));
        current.remaining -= take;
        offset += take;
        if (current.remaining === 0) {
          phase = { name: "terminator", finish: current.finish };
        }
      } else {
        if (chunk[offset] !== LF) {
          fail(new Error("git cat-file did not end an object with a newline"));
          return;
        }
        offset += 1;
        current.finish();
        startHeader();
      }
      if (broken !== undefined) {
        return;
      }
    }
    if (pending.length === 0) {
      clearTimer();
    }
  }

  function startProcess(): void {
    const started = runner.start("cat-file", ["--batch"]);
    proc = started;
    // Late events from an earlier git must not touch the reader.
    started.stdout.on("data", (chunk: Buffer | string) => {
      if (proc === started) {
        onData(
          typeof chunk === "string" ? Buffer.from(chunk, "latin1") : chunk,
        );
      }
    });
    started.stdout.on("error", () => {
      if (proc === started) {
        fail(new Error("Could not read from git cat-file"));
      }
    });
  }

  function send(blobId: string): void {
    proc.stdin.write(`${blobId}\n`);
  }

  /** True when git died between answers, the way it does on a missing object. */
  function diedBeforeAnswer(exit: GitExit): boolean {
    return (
      exit.exitCode === GIT_FATAL_EXIT &&
      pending.length > 0 &&
      phase.name === "header" &&
      phase.bytes.length === 0
    );
  }

  /** False when the check itself fails, so git's own exit is reported. */
  function checkPartialClone(): Promise<boolean> {
    partialCheck ??= isPartialClone(runner).catch(() => false);
    return partialCheck;
  }

  /** Answers the first pending read as missing and carries on with a new git. */
  function restartAfterMissing(): void {
    // A close() already waiting gives the new git its full time.
    closeTimer?.refresh();
    // A closing reader with no other read left needs no new git.
    if (!closed || pending.length > 1) {
      startProcess();
    }
    const request = takeRequest();
    for (const waiting of pending) {
      send(waiting.id);
    }
    if (closed) {
      proc.stdin.end();
    }
    request.resolve({ kind: "missing", blobId: request.id });
  }

  /** Deals with git having exited, by starting a new one or failing. */
  async function handleExit(exit: GitExit): Promise<void> {
    if (isBroken() || (closed && pending.length === 0)) {
      return;
    }
    if (diedBeforeAnswer(exit)) {
      restarting = true;
      clearTimer();
      const partial = await checkPartialClone();
      if (isBroken()) {
        return;
      }
      if (partial) {
        restarting = false;
        restartAfterMissing();
        armTimer();
        return;
      }
    }
    fail(exitError(exit));
  }

  /** Resolves once the last git has exited and nothing will replace it. */
  async function watchProcesses(): Promise<void> {
    let watching: GitProcess;
    do {
      watching = proc;
      await handleExit(await watching.exited);
    } while (proc !== watching);
  }

  startProcess();
  const finished = watchProcesses().catch(() => {
    fail(new Error("Could not restart git cat-file"));
  });

  async function doClose(): Promise<void> {
    closed = true;
    proc.stdin.end();
    const timedOut = await Promise.race([
      finished.then(() => false),
      new Promise<boolean>((resolve) => {
        closeTimer = setTimeout(() => {
          resolve(true);
        }, timeoutMs);
      }),
    ]);
    clearTimeout(closeTimer);
    if (timedOut) {
      fail(
        new GitCommandError(
          "cat-file",
          "timeout",
          `git cat-file did not exit within ${String(timeoutMs)} ms and was stopped.`,
        ),
      );
      // The partial clone check runs git too: leave nothing running.
      await partialCheck;
    }
  }

  return {
    async read(blobId) {
      if (closed) {
        throw new Error("The blob reader is closed");
      }
      if (broken !== undefined) {
        throw broken;
      }
      checkObjectId(blobId);
      return await new Promise<BlobResult>((resolve, reject) => {
        pending.push({ id: blobId, resolve, reject });
        if (timer === undefined) {
          armTimer();
        }
        // While git is being replaced, the restart sends every pending read.
        if (!restarting) {
          send(blobId);
        }
      });
    },
    close() {
      closePromise ??= doClose();
      return closePromise;
    },
  };
}
