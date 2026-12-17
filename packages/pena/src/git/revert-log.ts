import {
  MAX_REVERTED_IDS,
  type RevertCommit,
} from "../history/history-model.js";
import {
  checkLimit,
  DEFAULT_HISTORY_LIST_TIMEOUT_MS,
  failure,
} from "./history-log.js";
import {
  GitCommandError,
  type GitProcess,
  type GitRunner,
} from "./git-runner.js";
import { NulTokenizer } from "./nul-tokens.js";
import { checkObjectId } from "./ref-name.js";

export interface ListRevertsOptions {
  /** Full object ID. */
  readonly prodCommit: string;
  /** Full object ID, the same length as prodCommit. The read covers commits after it. */
  readonly sinceCommit?: string;
  /** Integer, 1 or more: the history listing's maxCommits. */
  readonly maxCommits: number;
  /** Integer, 1 or more. Default DEFAULT_HISTORY_LIST_TIMEOUT_MS. */
  readonly timeoutMs?: number;
  /**
   * Unix seconds, integer, 0 or more. Commits older than this are not
   * searched, so a long history is not walked to its start. A commit whose
   * committer time is earlier (a wrong clock) may be missed, which only means
   * it is counted, never wrongly left out.
   */
  readonly notBefore?: number;
}

const REVERT_TITLE_START = 'Revert "';
const REVERTS_LINE_START = "This reverts commit ";
const LOWER_HEX = /^[0-9a-f]+$/;
const ANY_HEX = /^[0-9a-fA-F]$/;

/**
 * The IDs a message names in "This reverts commit <id>" lines, in message
 * order, without repeats, at most MAX_REVERTED_IDS. An ID counts only when it
 * is lower-case hex of exactly `idLength` characters and the line ends there
 * or goes on with a character that is not a hex digit.
 */
export function findRevertedIds(
  message: string,
  idLength: number,
  truncated: boolean,
): readonly string[] {
  const lines = message.split("\n");
  if (truncated) {
    // The last line was cut off, so its ID may have been longer.
    lines.pop();
  }
  const found: string[] = [];
  for (const line of lines) {
    if (found.length >= MAX_REVERTED_IDS) {
      break;
    }
    if (!line.startsWith(REVERTS_LINE_START)) {
      continue;
    }
    const start = REVERTS_LINE_START.length;
    const id = line.slice(start, start + idLength);
    const next = line.charAt(start + idLength);
    if (
      id.length === idLength &&
      LOWER_HEX.test(id) &&
      !ANY_HEX.test(next) &&
      !found.includes(id)
    ) {
      found.push(id);
    }
  }
  return found;
}

/**
 * Reads the output of `git log -z --format="%H%x00%B"`: two NUL-ended fields
 * per commit, the ID and the whole message. Keeps only the commits that are
 * reverts. A message over the token limit is read up to that limit.
 */
class RevertLogParser {
  readonly reverts: RevertCommit[] = [];
  private readonly tokens = new NulTokenizer({ longTokens: "truncate" });
  private readonly decoder = new TextDecoder("utf-8", { ignoreBOM: true });
  private id: string | undefined;
  private records = 0;

  constructor(
    private readonly idLength: number,
    private readonly maxCommits: number,
  ) {}

  /** Reads one chunk. Returns false when the output can't be trusted. */
  feed(chunk: Buffer): boolean {
    const read = { ok: true };
    this.tokens.feed(chunk, (token, truncated) => {
      read.ok = this.readToken(token, truncated);
      return read.ok;
    });
    return read.ok;
  }

  /** Call once git has ended. Returns false when the output stopped in the middle of a record. */
  end(): boolean {
    return !this.tokens.unfinished && this.id === undefined;
  }

  private readToken(bytes: Buffer, truncated: boolean): boolean {
    const text = this.decoder.decode(bytes);
    if (this.id === undefined) {
      if (
        truncated ||
        text.length !== this.idLength ||
        !LOWER_HEX.test(text) ||
        this.records >= this.maxCommits
      ) {
        return false;
      }
      this.id = text;
      return true;
    }
    const id = this.id;
    this.id = undefined;
    this.records += 1;
    const newline = text.indexOf("\n");
    const title = newline === -1 ? text : text.slice(0, newline);
    const revertedIds = findRevertedIds(text, this.idLength, truncated);
    if (title.startsWith(REVERT_TITLE_START) || revertedIds.length > 0) {
      this.reverts.push({ id, revertedIds });
    }
    return true;
  }
}

/**
 * Lists the revert commits in `sinceCommit..prodCommit` (or all of
 * `prodCommit`), newest first, with the commit IDs each one names as undone.
 * A commit is a revert when its first line starts with `Revert "`, or when a
 * line of its message starts with `This reverts commit <id>`. Merge commits
 * are left out. Streams one `git log`; git's own message search makes the
 * first cut and the two rules are checked again on what it printed. A long
 * message is read up to 64 KiB.
 *
 * Rejects with Error, before git starts, for an ID that is not a full object
 * ID, IDs of different lengths or a bad limit. Rejects with GitCommandError
 * for a git failure, a timeout or output that can't be read; the message
 * never holds git's output. Answers only after git has exited.
 */
export async function listRevertCommits(
  runner: GitRunner,
  options: ListRevertsOptions,
): Promise<readonly RevertCommit[]> {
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
  const { notBefore } = options;
  if (
    notBefore !== undefined &&
    (!Number.isSafeInteger(notBefore) || notBefore < 0)
  ) {
    throw new Error("notBefore must be an integer of 0 or more");
  }

  if (sinceCommit === prodCommit) {
    return [];
  }
  const revision =
    sinceCommit === undefined ? prodCommit : `${sinceCommit}..${prodCommit}`;
  const idLength = prodCommit.length;
  const parser = new RevertLogParser(idLength, maxCommits);

  return await new Promise<readonly RevertCommit[]>((resolve, reject) => {
    let child: GitProcess | undefined;
    let settled = false;

    // Stops git and the timer, then answers once, after git has exited.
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
      fail(failure("The revert output could not be read."));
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
        "--no-color",
        "--no-show-signature",
        "--encoding=UTF-8",
        "--extended-regexp",
        `--grep=^${REVERT_TITLE_START}`,
        `--grep=^${REVERTS_LINE_START}[0-9a-f]{${String(idLength)}}`,
        "-z",
        "--format=%H%x00%B",
        ...(notBefore === undefined ? [] : [`--since=@${String(notBefore)}`]),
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
          resolve(parser.reverts);
        });
      }
    });
  });
}
