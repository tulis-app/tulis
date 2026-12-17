import {
  MAX_DOC_CHANGES_PER_COMMIT,
  type HistoryCommit,
  type HistoryListing,
} from "../history/history-model.js";
import { checkSide, RAW_RECORD, regularFileChange } from "./diff-tree.js";
import {
  GitCommandError,
  isNotFoundExit,
  type GitProcess,
  type GitRunner,
} from "./git-runner.js";
import { isSafeTreePath } from "./list-tree.js";
import { NulTokenizer } from "./nul-tokens.js";
import { checkObjectId } from "./ref-name.js";
import type { TreeChange } from "./diff-tree.js";
import type { TreeEntryKind } from "./tree-entry.js";

export const DEFAULT_HISTORY_LIST_TIMEOUT_MS = 60_000;

export interface ListHistoryOptions {
  /** Full object ID. */
  readonly prodCommit: string;
  /** Full object ID, the same length as prodCommit. */
  readonly sinceCommit?: string;
  readonly isDoc: (path: string) => boolean;
  /** Integer, 1 or more. */
  readonly maxCommits: number;
  /** Integer, 1 or more. */
  readonly timeoutMs?: number;
}

const HEADER_TIME = /^[0-9]{1,12}$/;
const REPLACEMENT_CHARACTER = String.fromCodePoint(0xfffd);

/** Throws when `value` is not an integer of 1 or more. */
export function checkLimit(name: string, value: number): void {
  if (!Number.isInteger(value) || value < 1) {
    throw new Error(`${name} must be an integer of 1 or more`);
  }
}

/** The commit being read: filled in as its raw records arrive. */
interface CommitDraft {
  readonly id: string;
  readonly time: number;
  filesChanged: number;
  docChanges: TreeChange[];
  docsOverLimit: boolean;
}

/** The two sides of a raw record, kept until its path token arrives. */
interface PendingRecord {
  readonly oldKind: TreeEntryKind | undefined;
  readonly newKind: TreeEntryKind | undefined;
  readonly oldId: string;
  readonly newId: string;
}

function finishDraft(draft: CommitDraft): HistoryCommit {
  return {
    id: draft.id,
    time: draft.time,
    filesChanged: draft.filesChanged,
    docChanges: draft.docChanges,
    docsOverLimit: draft.docsOverLimit,
  };
}

/**
 * Reads the output of `git log --raw -z --format="%H %ct"` token by token.
 * Keeps one commit's worth of doc changes at a time, so memory stays bounded.
 * Exported for the growth test only; call listHistoryCommits instead.
 */
export class HistoryLogParser {
  readonly commits: HistoryCommit[] = [];
  private current: CommitDraft | undefined;
  private pendingRecord: PendingRecord | undefined;
  private readonly tokens = new NulTokenizer();
  private readonly decoder = new TextDecoder("utf-8", { ignoreBOM: true });

  constructor(
    private readonly idLength: number,
    private readonly maxCommits: number,
    private readonly isDoc: (path: string) => boolean,
  ) {}

  /** Headers read so far, counting the commit still being read. */
  get headers(): number {
    return this.commits.length + (this.current === undefined ? 0 : 1);
  }

  /** Reads one chunk. Returns false when the output can't be trusted. */
  feed(chunk: Buffer): boolean {
    const read = { ok: true };
    const outcome = this.tokens.feed(chunk, (token) => {
      read.ok = this.readToken(token);
      return read.ok;
    });
    return read.ok && outcome !== "too-long";
  }

  /** Call once git has ended. Returns false when the output stopped in the middle of a token or a file entry. */
  end(): boolean {
    if (this.tokens.unfinished || this.pendingRecord !== undefined) {
      return false;
    }
    this.closeCommit();
    return true;
  }

  private closeCommit(): void {
    if (this.current !== undefined) {
      this.commits.push(finishDraft(this.current));
      this.current = undefined;
    }
  }

  /** Returns false when the token breaks the format. */
  private readToken(bytes: Buffer): boolean {
    const text = this.decoder.decode(bytes);
    if (this.pendingRecord !== undefined) {
      const record = this.pendingRecord;
      this.pendingRecord = undefined;
      return this.readPath(text, record);
    }
    // The first raw record after a header starts with a line break.
    const meta = text.startsWith("\n") ? text.slice(1) : text;
    const match = RAW_RECORD.exec(meta);
    if (match !== null) {
      return this.readRecord(match);
    }
    return this.readHeader(text);
  }

  private readHeader(text: string): boolean {
    const space = text.indexOf(" ");
    const id = text.slice(0, space);
    const time = text.slice(space + 1);
    if (
      space !== this.idLength ||
      !/^[0-9a-f]+$/.test(id) ||
      !HEADER_TIME.test(time) ||
      this.headers >= this.maxCommits
    ) {
      return false;
    }
    this.closeCommit();
    this.current = {
      id,
      time: Number(time),
      filesChanged: 0,
      docChanges: [],
      docsOverLimit: false,
    };
    return true;
  }

  private readRecord(match: RegExpExecArray): boolean {
    const [, oldMode = "", newMode = "", oldId = "", newId = ""] = match;
    if (this.current === undefined) {
      return false;
    }
    try {
      this.pendingRecord = {
        oldKind: checkSide(oldMode, oldId),
        newKind: checkSide(newMode, newId),
        oldId,
        newId,
      };
    } catch {
      return false;
    }
    return true;
  }

  private readPath(path: string, record: PendingRecord): boolean {
    const draft = this.current;
    if (draft === undefined || path === "") {
      return false;
    }
    draft.filesChanged += 1;
    // A name git could not decode, or one that could leave the repo, is
    // counted but never becomes a doc change.
    if (path.includes(REPLACEMENT_CHARACTER) || !isSafeTreePath(path)) {
      return true;
    }
    const change = regularFileChange(
      path,
      record.oldKind,
      record.newKind,
      record.oldId,
      record.newId,
    );
    if (change === undefined || draft.docsOverLimit || !this.isDoc(path)) {
      return true;
    }
    if (draft.docChanges.length >= MAX_DOC_CHANGES_PER_COMMIT) {
      draft.docsOverLimit = true;
      draft.docChanges = [];
    } else {
      draft.docChanges.push(change);
    }
    return true;
  }
}

/** A `log` failure with a fixed message, never git's own text. */
export function failure(message: string, exitCode?: number): GitCommandError {
  return new GitCommandError(
    "log",
    "exit",
    message,
    exitCode === undefined ? {} : { exitCode },
  );
}

/** True when `sinceCommit` is a commit in this repo. */
async function sinceExists(
  runner: GitRunner,
  sinceCommit: string,
  timeoutMs: number,
): Promise<boolean> {
  try {
    await runner.run(
      "rev-parse",
      ["-q", "--verify", `${sinceCommit}^{commit}`],
      { timeoutMs },
    );
    return true;
  } catch (error) {
    if (isNotFoundExit(error)) {
      return false;
    }
    throw error;
  }
}

/**
 * Lists the commits on the prod branch after `sinceCommit` (or the newest ones
 * when there is none), newest first, with the docs each one changed. Merge
 * commits are left out, so each edit is read once, in the commit that made it.
 * Streams `git log --raw` and reads trees only, so a partial clone downloads
 * nothing. A root commit shows every file as added.
 *
 * Answers `since-missing` when `sinceCommit` is not in this repo, and an empty
 * list without running git when it is the prod commit. Rejects with Error,
 * before git starts, for an ID that is not a full object ID, IDs of different
 * lengths or a bad limit. Rejects with GitCommandError for a git failure, a
 * timeout or output that can't be read; the message never holds git's output.
 * Answers only after git has exited.
 */
export async function listHistoryCommits(
  runner: GitRunner,
  options: ListHistoryOptions,
): Promise<HistoryListing> {
  const { prodCommit, sinceCommit, maxCommits } = options;
  const timeoutMs = options.timeoutMs ?? DEFAULT_HISTORY_LIST_TIMEOUT_MS;
  checkObjectId(prodCommit);
  if (sinceCommit !== undefined) {
    checkObjectId(sinceCommit);
    if (sinceCommit.length !== prodCommit.length) {
      throw new Error("sinceCommit and prodCommit must be the same length");
    }
  }
  checkLimit("maxCommits", maxCommits);
  checkLimit("timeoutMs", timeoutMs);

  if (sinceCommit === prodCommit) {
    return { kind: "listed", commits: [], reachedLimit: false };
  }
  if (
    sinceCommit !== undefined &&
    !(await sinceExists(runner, sinceCommit, timeoutMs))
  ) {
    return { kind: "since-missing" };
  }
  const revision =
    sinceCommit === undefined ? prodCommit : `${sinceCommit}..${prodCommit}`;
  const parser = new HistoryLogParser(
    prodCommit.length,
    maxCommits,
    options.isDoc,
  );

  return await new Promise<HistoryListing>((resolve, reject) => {
    let child: GitProcess | undefined;
    let settled = false;

    // Stops git and the timer, then answers once. The answer waits until git
    // has exited: a stopped git can still hold the repo folder on Windows
    // (a launcher plus the real git) until it is gone.
    const finish = (answer: () => void): void => {
      if (settled) {
        return;
      }
      settled = true;
      clearTimeout(timer);
      if (child === undefined) {
        answer();
        return;
      }
      child.stop();
      void child.exited.then(answer);
    };
    const fail = (error: GitCommandError): void => {
      finish(() => {
        reject(error);
      });
    };
    const broken = (): void => {
      fail(failure("The history output could not be read."));
    };

    const timer = setTimeout(() => {
      fail(
        new GitCommandError(
          "log",
          "timeout",
          "Reading the history took too long and was stopped.",
        ),
      );
    }, timeoutMs);

    try {
      child = runner.start("log", [
        "--no-merges",
        "--no-renames",
        "--no-relative",
        "--no-color",
        "--no-show-signature",
        "--raw",
        "--no-abbrev",
        "-z",
        "--format=%H %ct",
        `--max-count=${String(maxCommits)}`,
        revision,
      ]);
    } catch (error) {
      settled = true;
      clearTimeout(timer);
      reject(
        new GitCommandError("log", "spawn", "Could not start git log.", {
          cause: error,
        }),
      );
      return;
    }

    child.stdout.on("data", (chunk: Buffer) => {
      if (!settled && !parser.feed(chunk)) {
        broken();
      }
    });
    child.stdout.on("error", broken);
    void child.exited.then((exit) => {
      if (settled) {
        return;
      }
      if (exit.startError !== undefined) {
        fail(
          new GitCommandError("log", "spawn", "Could not start git log.", {
            cause: exit.startError,
          }),
        );
      } else if (exit.exitCode !== 0) {
        fail(
          failure("Reading the history failed.", exit.exitCode ?? undefined),
        );
      } else if (!parser.end()) {
        broken();
      } else {
        finish(() => {
          resolve({
            kind: "listed",
            commits: parser.commits,
            reachedLimit: parser.headers >= maxCommits,
          });
        });
      }
    });
  });
}
