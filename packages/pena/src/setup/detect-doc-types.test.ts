import { createTestRepo } from "@tulis/testkit";
import { describe, expect, it } from "vitest";
import { findGit } from "../git/find-git.js";
import { createGitRunner } from "../git/git-runner.js";
import { MAX_FRONTMATTER_BYTES } from "../markdown/frontmatter-data.js";
import {
  blockValues,
  leadingBlock,
  pickFrontmatterTypes,
} from "./detect-doc-types.js";
import { detectSetup } from "./detect-setup.js";

/** `withValue` pages cycling through `distinct` values, then pages with none. */
function values(
  withValue: number,
  without: number,
  distinct: number,
  key = "type",
): Map<string, string>[] {
  return [
    ...Array.from(
      { length: withValue },
      (_, index) => new Map([[key, `t${String(index % distinct)}`]]),
    ),
    ...Array.from({ length: without }, () => new Map<string, string>()),
  ];
}

describe("pickFrontmatterTypes", () => {
  it("counts a key at exactly half, and not just under", () => {
    expect(pickFrontmatterTypes(values(5, 5, 2))?.key).toBe("type");
    expect(pickFrontmatterTypes(values(49, 51, 2))).toBeUndefined();
  });

  it.each([
    [1, undefined],
    [2, "type"],
    [20, "type"],
    [21, undefined],
  ])("with %i different values picks %s", (distinct, key) => {
    expect(pickFrontmatterTypes(values(42, 0, distinct))?.key).toBe(key);
  });

  it("takes the first key that counts, in a fixed order", () => {
    const pages = [
      new Map([
        ["type", "a"],
        ["docType", "x"],
        ["content_type", "only"],
      ]),
      new Map([
        ["type", "b"],
        ["docType", "y"],
        ["content_type", "only"],
      ]),
    ];
    expect(pickFrontmatterTypes(pages)?.key).toBe("docType");
  });

  it("orders types by pages, then by name", () => {
    const pages = ["b", "c", "c", "a"].map((v) => new Map([["type", v]]));
    expect(pickFrontmatterTypes(pages)?.types).toEqual([
      { type: "c", docs: 2 },
      { type: "a", docs: 1 },
      { type: "b", docs: 1 },
    ]);
  });
});

describe("leadingBlock", () => {
  it.each([
    ["yaml", "---\ntype: a\n---\n"],
    ["toml", '+++\ntype = "a"\n+++\n'],
    ["CRLF", "---\r\ntype: a\r\n---\r\n"],
    ["a byte order mark", `${String.fromCodePoint(0xfeff)}---\nt: a\n---\n`],
    ["a lone CR", "---\rtype: a\r---\r"],
  ])("cuts after the closing line (%s)", (_name, block) => {
    expect(leadingBlock(Buffer.from(`${block}# Body\n---\n`))).toBe(block);
  });

  it("takes a closing line at the very end of a page", () => {
    expect(leadingBlock(Buffer.from("---\na: b\n---"))).toBe("---\na: b\n---");
  });

  it.each(["# Title\n---\na: b\n---\n", "---\na: b\n", "---\na: b\n+++\n", ""])(
    "finds none in %j",
    (text) => {
      expect(leadingBlock(Buffer.from(text))).toBeUndefined();
    },
  );

  it("does not look past the size limit", () => {
    const filler = "k: v\n".repeat(MAX_FRONTMATTER_BYTES / 5);
    expect(leadingBlock(Buffer.from(`---\n${filler}---\n`))).toBeUndefined();
  });

  it("does not take a line cut short by the limit as the closing line", () => {
    const start = "---\n";
    const filler = `${"x".repeat(MAX_FRONTMATTER_BYTES - start.length - 4)}\n`;
    const text = `${start}${filler}----\n---\n`;
    expect(leadingBlock(Buffer.from(text))).toBeUndefined();
  });
});

// The parser's time grows with the square of the size of these lines: several
// seconds at 1,600 of them.
const SLOW_LINE = "> :::note";
// Lone CRs end lines for the parser, so the block closes on its third line.
const EARLY_BLOCK = "---\na: 1\r---\r";
const CRAFTED_PAGE = `${EARLY_BLOCK}\r${`${SLOW_LINE}\r`.repeat(1600)}\n---\n`;

describe("a page whose settings block ends early", () => {
  it("is cut where the parser ends the block", () => {
    expect(leadingBlock(Buffer.from(CRAFTED_PAGE))).toBe(EARLY_BLOCK);
  });

  // A guard for both protections together: it fails only without both. The
  // test above and the block tests below each hold one of them.
  it("does not hold up the setup", { timeout: 60_000 }, async () => {
    const repo = await createTestRepo();
    try {
      await repo.commit({
        message: "docs",
        files: {
          "docs/a.md": "---\ntype: guide\n---\n",
          "docs/b.md": "---\ntype: task\n---\n",
          "docs/c.md": CRAFTED_PAGE,
        },
      });
      const runner = createGitRunner(await findGit(), repo.dir);
      const started = performance.now();
      const setup = await detectSetup(runner);
      expect(performance.now() - started).toBeLessThan(10_000);
      expect(setup.docTypes.key).toBe("type");
    } finally {
      repo.cleanup();
    }
  });
});

describe("blockValues", () => {
  // No block of page settings, so the parser reads all of it as Markdown.
  const crafted = (lines: number): string => `${SLOW_LINE}\n`.repeat(lines);

  it("reads the type values of a block", () => {
    expect(blockValues("---\ntype: guide\n---\n")).toEqual(
      new Map([["type", "guide"]]),
    );
  });

  it("finds nothing when the block takes longer than the limit", () => {
    const started = performance.now();
    expect(blockValues(crafted(1600), 200)).toEqual(new Map());
    expect(performance.now() - started).toBeLessThan(4000);
  });

  // Without the limit this block takes minutes.
  it("has a limit of its own", { timeout: 60_000 }, () => {
    const started = performance.now();
    expect(blockValues(crafted(3200))).toEqual(new Map());
    expect(performance.now() - started).toBeLessThan(20_000);
  });
});
