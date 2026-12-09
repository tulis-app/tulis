import type { LastChangedDates } from "../checker/evidence-model.js";
import type { GitProcess, GitRunner } from "./git-runner.js";
import { checkObjectId } from "./ref-name.js";

export const DEFAULT_LAST_CHANGED_TIME_LIMIT_MS = 200;
export const DEFAULT_LAST_CHANGED_MAX_COMMITS = 50_000;

export interface ReadLastChangedOptions {
  /** Integer, 1 or more. */
  readonly timeLimitMs?: number;
  /** Integer, 1 or more. */
  readonly maxCommits?: number;
}

/** The longest token (header, raw meta or path) we accept, in bytes. */
const MAX_TOKEN_BYTES = 64 * 1024;

const META_TOKEN =
  /^:[0-7]{6} [0-7]{6} [0-9a-f]{40}(?:[0-9a-f]{24})? [0-9a-f]{40}(?:[0-9a-f]{24})? [A-Z][0-9]{0,3}$/;
const HEADER_TOKEN = /^[0-9]{1,12}$/;

function checkLimit(name: string, value: number): void {
  if (!Number.isInteger(value) || value < 1) {
    throw new Error(`${name} must be an integer of 1 or more`);
  }
}

const UNAVAILABLE: LastChangedDates = {
  dates: new Map(),
  status: "unavailable",
};

/**
 * Reads the output of `git log --raw -z --format=%ct` token by token. Keeps
 * only the bytes of the token being read, so memory stays bounded.
 */
class LogParser {
  readonly dates = new Map<string, number>();
  headers = 0;
  private time: number | undefined;
  private expectPath = false;
  private pending: Buffer[] = [];
  private pendingBytes = 0;
  private readonly decoder = new TextDecoder("utf-8");

  constructor(private readonly wanted: ReadonlySet<string>) {}

  /** True when every wanted path has a date. */
  get done(): boolean {
    return this.dates.size >= this.wanted.size;
  }

  /** True when the output stopped in the middle of a token or a file entry. */
  get endedMidRecord(): boolean {
    return this.pendingBytes > 0 || this.expectPath;
  }

  /** Reads one chunk. Returns "broken" when the output can't be trusted, "done" when every wanted path is dated, or undefined to keep going. */
  feed(chunk: Buffer): "broken" | "done" | undefined {
    let start = 0;
    while (start <= chunk.length) {
      const end = chunk.indexOf(0, start);
      if (end === -1) {
        const rest = chunk.subarray(start);
        if (rest.length > 0) {
          this.pending.push(rest);
          this.pendingBytes += rest.length;
          if (this.pendingBytes > MAX_TOKEN_BYTES) {
            return "broken";
          }
        }
        return undefined;
      }
      const piece = chunk.subarray(start, end);
      const token =
        this.pending.length === 0
          ? piece
          : Buffer.concat([...this.pending, piece]);
      this.pending = [];
      this.pendingBytes = 0;
      if (token.length > MAX_TOKEN_BYTES || !this.readToken(token)) {
        return "broken";
      }
      if (this.done) {
        return "done";
      }
      start = end + 1;
    }
    return undefined;
  }

  /** Returns false when the token breaks the format. */
  private readToken(bytes: Buffer): boolean {
    const text = this.decoder.decode(bytes);
    if (this.expectPath) {
      this.expectPath = false;
      if (
        this.time !== undefined &&
        this.wanted.has(text) &&
        !this.dates.has(text)
      ) {
        this.dates.set(text, this.time);
      }
      return true;
    }
    const meta = text.startsWith("\n") ? text.slice(1) : text;
    if (META_TOKEN.test(meta)) {
      if (this.time === undefined) {
        return false;
      }
      this.expectPath = true;
      return true;
    }
    if (HEADER_TOKEN.test(meta)) {
      this.time = Number(meta);
      this.headers += 1;
      return true;
    }
    return false;
  }
}

/**
 * True when the commit has no parent in this clone: a depth-1 shallow clone
 * (git hides the parents of the boundary commit) or a repo with one commit.
 * Any git problem answers false, so the normal read runs and nothing new can fail.
 * Its time is not part of the history read's time limit.
 */
async function hasNoParent(
  runner: GitRunner,
  prodCommit: string,
  timeLimitMs: number,
): Promise<boolean> {
  try {
    // `<commit>^@` lists every parent; the output is empty when there are none.
    // A hung git stops at the read's own time limit, so the answer stays in time.
    const parents = await runner.run("rev-parse", [`${prodCommit}^@`], {
      timeoutMs: timeLimitMs,
    });
    return parents.trim() === "";
  } catch {
    return false;
  }
}

/**
 * When each wanted doc last changed on the prod branch: the committer time (Unix
 * seconds) of the newest first-parent commit that touched it. Reads the history
 * once, newest first, and stops as soon as every path is dated or the time or
 * commit limit is reached. A merge counts as a change relative to its first
 * parent. Reads trees only, so a partial clone downloads nothing.
 *
 * Skips the history when the prod commit has no parent in this clone (depth-1
 * checkouts, one-commit repos): git shows that commit as a root that adds
 * every file, so all docs would get one date and nothing is learned. That read
 * can also be slow on a big tree and hit the time limit, giving a false
 * "limited". The answer is then { dates: empty, status: "complete" }, which
 * orders evidence the same way as one date for every doc.
 *
 * Rejects with Error, before git starts, only for a `prodCommit` that is not a
 * full object ID or a bad limit. Never rejects for git or output problems: those
 * give status "unavailable". An empty `paths` gives { dates: empty, status:
 * "complete" } without running git.
 */
export async function readLastChangedDates(
  runner: GitRunner,
  prodCommit: string,
  paths: ReadonlySet<string>,
  options: ReadLastChangedOptions = {},
): Promise<LastChangedDates> {
  checkObjectId(prodCommit);
  const timeLimitMs = options.timeLimitMs ?? DEFAULT_LAST_CHANGED_TIME_LIMIT_MS;
  const maxCommits = options.maxCommits ?? DEFAULT_LAST_CHANGED_MAX_COMMITS;
  checkLimit("timeLimitMs", timeLimitMs);
  checkLimit("maxCommits", maxCommits);
  if (paths.size === 0) {
    return { dates: new Map(), status: "complete" };
  }

  // The parent check has its own limit of the same length. It does not count
  // toward the history read's limit, which starts after it.
  if (await hasNoParent(runner, prodCommit, timeLimitMs)) {
    return { dates: new Map(), status: "complete" };
  }
  const startedAt = Date.now();

  const parser = new LogParser(paths);

  return await new Promise<LastChangedDates>((resolve) => {
    let child: GitProcess | undefined;
    let settled = false;

    // Stops git and the timer, then answers once. The answer waits until git
    // has exited: a stopped git can still hold the repo folder on Windows
    // (a launcher plus the real git) until it is gone.
    const finish = (result: LastChangedDates): void => {
      if (settled) {
        return;
      }
      settled = true;
      clearTimeout(timer);
      if (child === undefined) {
        resolve(result);
        return;
      }
      child.stop();
      void child.exited.then(() => {
        resolve(result);
      });
    };
    const finishDated = (status: "complete" | "limited"): void => {
      finish({ dates: parser.dates, status });
    };

    // The limit counts from the start of the history read, including git's
    // start-up; the parent check before it has its own limit of the same length.
    const remaining = Math.max(0, timeLimitMs - (Date.now() - startedAt));
    const timer = setTimeout(() => {
      finishDated("limited");
    }, remaining);

    try {
      child = runner.start("log", [
        "--first-parent",
        "--diff-merges=first-parent",
        "--no-renames",
        "--no-relative",
        "--no-color",
        "--no-show-signature",
        "--raw",
        "--no-abbrev",
        "-z",
        "--format=%ct",
        `--max-count=${String(maxCommits)}`,
        prodCommit,
      ]);
    } catch {
      finish(UNAVAILABLE);
      return;
    }

    child.stdout.on("data", (chunk: Buffer) => {
      if (settled) {
        return;
      }
      const outcome = parser.feed(chunk);
      if (outcome === "broken") {
        finish(UNAVAILABLE);
      } else if (outcome === "done") {
        finishDated("complete");
      }
    });
    child.stdout.on("error", () => {
      finish(UNAVAILABLE);
    });
    void child.exited.then((exit) => {
      if (
        exit.startError !== undefined ||
        exit.exitCode !== 0 ||
        parser.endedMidRecord
      ) {
        finish(UNAVAILABLE);
      } else {
        finishDated(parser.headers >= maxCommits ? "limited" : "complete");
      }
    });
  });
}
