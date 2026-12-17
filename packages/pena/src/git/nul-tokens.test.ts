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
