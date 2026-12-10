import { describe, expect, it } from "vitest";
import { expectFasterThan } from "@tulis/testkit";
import {
  htmlCommentBody,
  mdxCommentBody,
  readIgnoreComment,
} from "./ignore-comment.js";

/**
 * Runs `run`, checks it finishes under `limitMs` and returns its value. Alone
 * every call in this file takes 0.2 ms or less; the limits (50 and 100 ms) are
 * hundreds of times that, for a busy machine or a slow CI runner, yet far
 * below what a rescan per character of 100,000 characters would cost.
 */
function fast<T>(run: () => T, limitMs: number): T {
  const results: { value: T }[] = [];
  expectFasterThan(
    () => {
      results.push({ value: run() });
    },
    limitMs,
    { label: "reading an ignore comment" },
  );
  const last = results.at(-1);
  if (last === undefined) {
    throw new Error("the call did not run");
  }
  return last.value;
}

describe("ignore comment security", () => {
  it("rejects a 1,001-character ignore body as too-long", () => {
    const body = "tulis-ignore" + " ".repeat(989);
    expect(body).toHaveLength(1001);
    expect(readIgnoreComment(body)).toEqual({
      status: "malformed",
      problem: "too-long",
    });
    expect(readIgnoreComment("  TULIS-IGNORE" + "a".repeat(1000))).toEqual({
      status: "malformed",
      problem: "too-long",
    });
  });

  it("does not treat a long ordinary comment as an ignore", () => {
    expect(readIgnoreComment("todo " + "a".repeat(996))).toEqual({
      status: "not-ignore",
    });
  });

  it("reads a 1,000-character body of many pieces quickly", () => {
    const body = "tulis-ignore " + "a.b, ".repeat(196) + "a.b" + " ".repeat(4);
    expect(body).toHaveLength(1000);
    const value = fast(() => readIgnoreComment(body), 50);
    expect(value.status).toBe("ignore");
  });

  it.each([",", ":", " ", "\t", "\n"])(
    "returns quickly for 100,000 of %j",
    (char) => {
      const text = char.repeat(100_000);
      const value = fast(() => readIgnoreComment(text), 50);
      expect(value.status).toBe("not-ignore");
    },
  );

  it("is quick on a long ignore body of commas", () => {
    const text = "tulis-ignore" + ",".repeat(100_000);
    const value = fast(() => readIgnoreComment(text), 50);
    expect(value).toEqual({ status: "malformed", problem: "too-long" });
  });

  it("returns undefined quickly for 1 MB of repeated openers", () => {
    const html = "<!--".repeat(262_144);
    const mdx = "/*".repeat(524_288);
    expect(fast(() => htmlCommentBody(html), 100)).toBeUndefined();
    expect(fast(() => mdxCommentBody(mdx), 100)).toBeUndefined();
  });

  it("replaces bidi and control characters in a reason", () => {
    const reading = readIgnoreComment(
      "tulis-ignore: a\u202eb\u2066c\u0000d\u001be\u200ff\u061cg",
    );
    expect(reading).toEqual({
      status: "ignore",
      comment: { kind: "next", checks: [], reason: "a?b?c?d?e?f?g" },
    });
  });
});
