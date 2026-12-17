import { describe, expect, it } from "vitest";
import {
  MAX_TOKEN_BYTES,
  NulTokenizer,
  type FeedOutcome,
} from "./nul-tokens.js";

interface Read {
  readonly tokens: string[];
  readonly outcome: FeedOutcome;
}

function feed(tokenizer: NulTokenizer, chunk: Buffer): Read {
  const tokens: string[] = [];
  const outcome = tokenizer.feed(chunk, (token) => {
    tokens.push(token.toString("utf8"));
    return true;
  });
  return { tokens, outcome };
}

describe("NulTokenizer", () => {
  it("gives whole tokens from one chunk", () => {
    const tokenizer = new NulTokenizer();
    expect(feed(tokenizer, Buffer.from("ab\0cd\0"))).toEqual({
      tokens: ["ab", "cd"],
      outcome: "more",
    });
    expect(tokenizer.unfinished).toBe(false);
  });

  it("joins a token split across chunks, even one byte at a time", () => {
    const tokenizer = new NulTokenizer();
    const tokens: string[] = [];
    for (const byte of Buffer.from("abc\0de\0")) {
      tokens.push(...feed(tokenizer, Buffer.from([byte])).tokens);
    }
    expect(tokens).toEqual(["abc", "de"]);
  });

  it("gives empty tokens", () => {
    const tokenizer = new NulTokenizer();
    expect(feed(tokenizer, Buffer.from("\0a\0\0")).tokens).toEqual([
      "",
      "a",
      "",
    ]);
  });

  it("reports bytes after the last NUL as unfinished", () => {
    const tokenizer = new NulTokenizer();
    expect(feed(tokenizer, Buffer.from("ab\0cd")).tokens).toEqual(["ab"]);
    expect(tokenizer.unfinished).toBe(true);
    expect(feed(tokenizer, Buffer.from("e\0")).tokens).toEqual(["cde"]);
    expect(tokenizer.unfinished).toBe(false);
  });

  it("keeps raw bytes, not decoded text", () => {
    const tokenizer = new NulTokenizer();
    const seen: Buffer[] = [];
    tokenizer.feed(Buffer.from([0xff, 0xfe, 0]), (token) => {
      seen.push(token);
      return true;
    });
    expect([...(seen[0] ?? [])]).toEqual([0xff, 0xfe]);
  });

  it("stops reading the chunk when the caller says so", () => {
    const tokenizer = new NulTokenizer();
    const tokens: string[] = [];
    const outcome = tokenizer.feed(Buffer.from("a\0b\0c\0"), (token) => {
      tokens.push(token.toString());
      return tokens.length < 2;
    });
    expect(outcome).toBe("stopped");
    expect(tokens).toEqual(["a", "b"]);
  });

  it("accepts a token of exactly the cap and refuses one byte more", () => {
    const exact = new NulTokenizer();
    const full = Buffer.alloc(MAX_TOKEN_BYTES, 0x61);
    expect(feed(exact, Buffer.concat([full, Buffer.from([0])])).outcome).toBe(
      "more",
    );
    const over = new NulTokenizer();
    const tooLong = Buffer.alloc(MAX_TOKEN_BYTES + 1, 0x61);
    expect(feed(over, Buffer.concat([tooLong, Buffer.from([0])])).outcome).toBe(
      "too-long",
    );
  });

  it("refuses a token that never ends once it passes the cap", () => {
    const tokenizer = new NulTokenizer();
    const chunk = Buffer.alloc(16 * 1024, 0x61);
    const outcomes: FeedOutcome[] = [];
    for (let i = 0; i < 5; i += 1) {
      outcomes.push(feed(tokenizer, chunk).outcome);
    }
    expect(outcomes).toEqual(["more", "more", "more", "more", "too-long"]);
  });

  it("refuses a long token whose end arrives in a later chunk", () => {
    const tokenizer = new NulTokenizer();
    expect(feed(tokenizer, Buffer.alloc(MAX_TOKEN_BYTES, 0x61)).outcome).toBe(
      "more",
    );
    expect(feed(tokenizer, Buffer.from("b\0")).outcome).toBe("too-long");
  });
});

describe("NulTokenizer that truncates long tokens", () => {
  function truncating(): NulTokenizer {
    return new NulTokenizer({ longTokens: "truncate" });
  }

  function run(
    tokenizer: NulTokenizer,
    chunk: Buffer,
    seen: { length: number; truncated: boolean }[],
  ): FeedOutcome {
    return tokenizer.feed(chunk, (token, truncated) => {
      seen.push({ length: token.length, truncated });
      return true;
    });
  }

  it("hands over the first bytes of a long token and reads on", () => {
    const tokenizer = truncating();
    const seen: { length: number; truncated: boolean }[] = [];
    const big = Buffer.alloc(MAX_TOKEN_BYTES * 3, 0x61);
    const outcome = run(
      tokenizer,
      Buffer.concat([Buffer.from("ab\0"), big, Buffer.from("\0cd\0")]),
      seen,
    );
    expect(outcome).toBe("more");
    expect(seen).toEqual([
      { length: 2, truncated: false },
      { length: MAX_TOKEN_BYTES, truncated: true },
      { length: 2, truncated: false },
    ]);
    expect(tokenizer.unfinished).toBe(false);
  });

  it("throws the rest away as it streams, keeping the first bytes", () => {
    // The discard flag only saves memory: without it the held bytes are cut
    // again on every chunk and the tokens come out the same. This test is a
    // guard for the first bytes and the truncated flag, not proof of the
    // memory saving.
    const tokenizer = truncating();
    const tokens: { text: string; truncated: boolean }[] = [];
    const take = (chunk: Buffer): FeedOutcome =>
      tokenizer.feed(chunk, (token, truncated) => {
        tokens.push({ text: token.toString("latin1"), truncated });
        return true;
      });
    const chunk = Buffer.alloc(16 * 1024, 0x61);
    take(Buffer.from("b"));
    for (let i = 0; i < 20; i += 1) {
      expect(take(chunk)).toBe("more");
      expect(tokenizer.unfinished).toBe(true);
    }
    expect(take(Buffer.from("\0z\0"))).toBe("more");
    expect(tokens).toHaveLength(2);
    expect(tokens[0]?.truncated).toBe(true);
    expect(tokens[0]?.text).toBe(`b${"a".repeat(MAX_TOKEN_BYTES - 1)}`);
    expect(tokens[1]).toEqual({ text: "z", truncated: false });
  });

  it("keeps a token of exactly the limit whole", () => {
    const tokenizer = truncating();
    const seen: { length: number; truncated: boolean }[] = [];
    run(
      tokenizer,
      Buffer.concat([Buffer.alloc(MAX_TOKEN_BYTES, 0x61), Buffer.from([0])]),
      seen,
    );
    expect(seen).toEqual([{ length: MAX_TOKEN_BYTES, truncated: false }]);
  });

  it("marks a token truncated when one byte past the limit arrives later", () => {
    const tokenizer = truncating();
    const seen: { length: number; truncated: boolean }[] = [];
    run(tokenizer, Buffer.alloc(MAX_TOKEN_BYTES, 0x61), seen);
    run(tokenizer, Buffer.from("b\0"), seen);
    expect(seen).toEqual([{ length: MAX_TOKEN_BYTES, truncated: true }]);
  });

  it("still stops when onToken says so", () => {
    const tokenizer = truncating();
    const outcome = tokenizer.feed(Buffer.from("a\0b\0"), () => false);
    expect(outcome).toBe("stopped");
  });

  it("leaves the default tokenizer refusing long tokens", () => {
    const tokenizer = new NulTokenizer();
    const seen: { length: number; truncated: boolean }[] = [];
    const outcome = run(
      tokenizer,
      Buffer.concat([
        Buffer.alloc(MAX_TOKEN_BYTES + 1, 0x61),
        Buffer.from([0]),
      ]),
      seen,
    );
    expect(outcome).toBe("too-long");
    expect(seen).toEqual([]);
  });
});
