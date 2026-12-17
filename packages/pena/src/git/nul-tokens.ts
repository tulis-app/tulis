/** The longest token we accept, in bytes. */
export const MAX_TOKEN_BYTES = 64 * 1024;

/** What `feed` tells the caller. */
export type FeedOutcome = "more" | "stopped" | "too-long";

/**
 * Splits a stream of bytes at NUL bytes, as `git log -z` writes its output.
 * Keeps only the bytes of the token being read, so memory stays bounded by
 * MAX_TOKEN_BYTES whatever the stream holds.
 */
export class NulTokenizer {
  private pending: Buffer[] = [];
  private pendingBytes = 0;

  /** True when bytes after the last NUL are waiting for their NUL. */
  get unfinished(): boolean {
    return this.pendingBytes > 0;
  }

  /**
   * Reads one chunk and hands each whole token to `onToken`, in order. Empty
   * tokens are handed over too. `onToken` returns false to stop reading the
   * chunk. Gives "too-long" when a token passes MAX_TOKEN_BYTES; the
   * tokenizer is not used again after that.
   */
  feed(chunk: Buffer, onToken: (token: Buffer) => boolean): FeedOutcome {
    let start = 0;
    while (start <= chunk.length) {
      const end = chunk.indexOf(0, start);
      if (end === -1) {
        return this.keep(chunk.subarray(start));
      }
      const piece = chunk.subarray(start, end);
      const token =
        this.pending.length === 0
          ? piece
          : Buffer.concat([...this.pending, piece]);
      this.pending = [];
      this.pendingBytes = 0;
      if (token.length > MAX_TOKEN_BYTES) {
        return "too-long";
      }
      if (!onToken(token)) {
        return "stopped";
      }
      start = end + 1;
    }
    return "more";
  }

  /** Holds the bytes after the last NUL until the next chunk. */
  private keep(rest: Buffer): FeedOutcome {
    if (rest.length > 0) {
      this.pending.push(rest);
      this.pendingBytes += rest.length;
      if (this.pendingBytes > MAX_TOKEN_BYTES) {
        return "too-long";
      }
    }
    return "more";
  }
}
