import { bestTime, expectLinearTime } from "@tulis/testkit";
import { afterEach, describe, expect, it, vi } from "vitest";
import { PREPARE_TIME_LIMIT_MS } from "../prepare/doc-preparer.js";
import { findPairsOnPage } from "./pairs-on-page.js";
import type { PendingGroup } from "./pending-types.js";

const control = vi.hoisted(() => ({ tooSlow: false, limitMs: 0 }));

vi.mock("../prepare/time-limit.js", async (importOriginal) => {
  const real =
    await importOriginal<typeof import("../prepare/time-limit.js")>();
  return {
    runWithTimeLimit: <T>(run: () => T, limit: number) => {
      control.limitMs = limit;
      return control.tooSlow
        ? ({ kind: "time-limit" } as const)
        : real.runWithTimeLimit(run, limit);
    },
  };
});

afterEach(() => {
  control.tooSlow = false;
});

function pair(first: string, second: string): PendingGroup {
  return {
    id: `${first}-${second}`.replaceAll(" ", "-"),
    words: [first, second],
    templates: undefined,
    history: undefined,
  };
}

const PAIRS = [pair("click", "tap"), pair("choose", "pick")];

function places(
  text: string,
  path = "docs/a.md",
  pairs: readonly PendingGroup[] = PAIRS,
): readonly number[] {
  return findPairsOnPage({ text, path, pairs });
}

describe("findPairsOnPage", () => {
  it("finds a pair when either word is in the prose", () => {
    expect(places("Click the button.\n")).toStrictEqual([0]);
    expect(places("Tap the button.\n")).toStrictEqual([0]);
    expect(places("## How to pick a name\n")).toStrictEqual([1]);
    expect(places("Nothing to see.\n")).toStrictEqual([]);
  });

  it("finds an inflected form", () => {
    expect(places("She was choosing a name.\n")).toStrictEqual([1]);
    expect(places("He clicked twice.\n")).toStrictEqual([0]);
  });

  it.each([
    ["inline code", "Run `click` now.\n"],
    ["a code block", "```\nclick\n```\n"],
    ["a link's target", "Read [the guide](https://example.com/click).\n"],
    ["HTML", "<div>\nclick\n</div>\n"],
    [
      "an ignored passage",
      "<!-- tulis-ignore-start -->\nClick it.\n<!-- tulis-ignore-end -->\n",
    ],
  ])("leaves out %s", (_name, text) => {
    expect(places(text)).toStrictEqual([]);
  });

  it("reads MDX by the file name", () => {
    const comment = "{/* click */}\n\nNothing here.\n";
    expect(places(comment, "C:\\docs\\A.MDX")).toStrictEqual([]);
    expect(places(comment, "docs/a.md")).toStrictEqual([0]);
    expect(places("<A />\n\nTap it.\n", "docs/a.mdx")).toStrictEqual([0]);
  });

  it("reads a page that starts with a byte order mark", () => {
    const mark = String.fromCodePoint(0xfeff);
    expect(places(`${mark}# Click here\n`)).toStrictEqual([0]);
  });

  it("gives nothing for broken MDX", () => {
    expect(places("Click <A>.\n", "docs/a.mdx")).toStrictEqual([]);
  });

  it("gives nothing for a page that is not Markdown", () => {
    expect(places("Click it.\n", "docs/a.txt")).toStrictEqual([]);
  });

  it("gives nothing for a page that takes too long", () => {
    control.tooSlow = true;
    expect(places("Click it.\n")).toStrictEqual([]);
    expect(control.limitMs).toBe(PREPARE_TIME_LIMIT_MS);
  });

  it("keeps the order of many pairs that share a word", () => {
    const pairs = Array.from({ length: 500 }, (_, n) =>
      n % 2 === 0
        ? pair("click", `word${String(n)}`)
        : pair(`other${String(n)}`, `word${String(n)}`),
    );
    expect(places("Click it, then word7.\n", "a.md", pairs)).toStrictEqual(
      pairs.flatMap((_, n) => (n % 2 === 0 || n === 7 ? [n] : [])),
    );
  });

  it("stays fast when every pair shares a word", { timeout: 30_000 }, () => {
    const pairs = Array.from({ length: 500 }, (_, n) =>
      pair("click", `word${String(n)}`),
    );
    const text = `${"click ".repeat(20)}now.\n\n`.repeat(40);
    expect(bestTime(() => places(text, "a.md", pairs))).toBeLessThan(600);
  });

  // A guard: reading the page takes most of the time, so only a very slow
  // search would show here.
  it("takes time in line with the page's length", { timeout: 30_000 }, () => {
    expectLinearTime({
      prepare: (lines) => {
        const text = "Click and pick it.\n\n".repeat(lines);
        return () => places(text);
      },
      probe: { size: 125, limitMs: 500 },
      sizes: [125, 1000],
      smallLimitMs: 500,
      largeLimitMs: 2000,
      slack: 3,
      floorMs: 200,
    });
  });
});
