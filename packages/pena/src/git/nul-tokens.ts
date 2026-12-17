/** The longest token we accept, in bytes. */
export const MAX_TOKEN_BYTES = 64 * 1024;

/** What `feed` tells the caller. */
export type FeedOutcome = "more" | "stopped" | "too-long";

export interface NulTokenizerOptions {
  /**
   * What to do with a token longer than MAX_TOKEN_BYTES. "fail" (the default)
   * makes `feed` answer "too-long". "truncate" hands over the first
   * MAX_TOKEN_BYTES bytes, with `truncated` true, and throws the rest away as
   * it streams.
   */
  readonly longTokens?: "fail" | "truncate";
}

/**
 * Splits a stream of bytes at NUL bytes, as `git log -z` writes its output.
 * Keeps only the bytes of the token being read, so memory stays bounded by
 * MAX_TOKEN_BYTES whatever the stream holds.
 */
export class NulTokenizer {
  private pending: Buffer[] = [];
  private pendingBytes = 0;
  /** True while the rest of an over-long token is being thrown away. */
  private discarding = false;
  private readonly truncates: boolean;

  constructor(options: NulTokenizerOptions = {}) {
    this.truncates = options.longTokens === "truncate";
  }

  /** True when bytes after the last NUL are waiting for their NUL. */
  get unfinished(): boolean {
    return this.pendingBytes > 0;
  }

  /**
   * Reads one chunk and hands each whole token to `onToken`, in order. Empty
   * tokens are handed over too. `truncated` is true when the token was longer
   * than MAX_TOKEN_BYTES and only its start is given. `onToken` returns false
   * to stop reading the chunk. Gives "too-long" when a token passes
   * MAX_TOKEN_BYTES and the tokenizer does not truncate; the tokenizer is not
   * used again after that.
   */
  feed(
    chunk: Buffer,
    onToken: (token: Buffer, truncated: boolean) => boolean,
  ): FeedOutcome {
    let start = 0;
    while (start <= chunk.length) {
      const end = chunk.indexOf(0, start);
      if (end === -1) {
        return this.keep(chunk.subarray(start));
      }
      const piece = this.discarding
        ? Buffer.alloc(0)
        : chunk.subarray(start, end);
      let token =
        this.pending.length === 0
          ? piece
          : Buffer.concat([...this.pending, piece]);
      let truncated = this.discarding;
      this.pending = [];
      this.pendingBytes = 0;
      this.discarding = false;
      if (token.length > MAX_TOKEN_BYTES) {
        if (!this.truncates) {
          return "too-long";
        }
        token = token.subarray(0, MAX_TOKEN_BYTES);
        truncated = true;
      }
      if (!onToken(token, truncated)) {
        return "stopped";
      }
      start = end + 1;
    }
    return "more";
  }

  /** Holds the bytes after the last NUL until the next chunk. */
  private keep(rest: Buffer): FeedOutcome {
    if (rest.length === 0 || this.discarding) {
      return "more";
    }
    this.pending.push(rest);
    this.pendingBytes += rest.length;
    if (this.pendingBytes > MAX_TOKEN_BYTES) {
      if (!this.truncates) {
        return "too-long";
      }
      // Keep a private copy of the first bytes, so a big chunk is not held.
      const head = Buffer.from(
        Buffer.concat(this.pending).subarray(0, MAX_TOKEN_BYTES),
      );
      this.pending = [head];
      this.pendingBytes = head.length;
      this.discarding = true;
    }
    return "more";
  }
}
