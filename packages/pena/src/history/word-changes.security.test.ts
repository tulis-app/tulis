import {
  expectFasterThan,
  expectLinearTime,
  repeatToSize,
} from "@tulis/testkit";
import { describe, expect, it } from "vitest";
import {
  MAX_BLOCK_CHARS,
  MAX_LINE_EDITS,
  findWordChanges,
} from "./word-changes.js";

const MIB = 1024 * 1024;

/** Many short lines of plain words, each distinct. */
function docLines(count: number): string[] {
  return Array.from(
    { length: count },
    (_, i) => `Line ${String(i)} of the guide says to click Login now.`,
  );
}

/** The same doc with `edits` evenly spread lines changed. */
function editEvery(lines: readonly string[], step: number): string[] {
  return lines.map((line, i) =>
    i % step === 0 ? line.replace("Login", "Log in") : line,
  );
}

describe("findWordChanges timing", () => {
  it("compares a 1 MiB doc with 10 word edits", () => {
    const lines = docLines(Math.ceil(MIB / 45));
    const before = lines.join("\n");
    const after = editEvery(lines, Math.ceil(lines.length / 10)).join("\n");
    expect(before.length).toBeGreaterThan(MIB);
    let found = 0;
    expectFasterThan(() => {
      const result = findWordChanges(before, after);
      found = result.kind === "compared" ? result.changes.length : -1;
    }, 3000);
    expect(found).toBe(10);
  });

  it("grows linearly with the size of a doc with a few edits", () => {
    expectLinearTime({
      prepare: (size) => {
        const lines = docLines(size);
        const before = lines.join("\n");
        const after = editEvery(lines, Math.ceil(size / 10)).join("\n");
        return () => findWordChanges(before, after);
      },
      probe: { size: 4000, limitMs: 1000 },
      sizes: [5000, 10_000, 20_000],
      smallLimitMs: 2000,
      largeLimitMs: 3000,
      slack: 4,
      floorMs: 1000,
    });
  });

  it("compares 400 edited lines, the most the line limit allows", () => {
    const lines = docLines(800);
    const before = lines.join("\n");
    const after = lines
      .map((line, i) => (i % 2 === 0 ? line.replace("Login", "Log in") : line))
      .join("\n");
    expectFasterThan(() => {
      findWordChanges(before, after);
    }, 3000);
    const result = findWordChanges(before, after);
    expect(result.kind === "compared" && result.changes.length).toBe(400);
  });

  it("gives up on 2,000 edited lines at the line limit", () => {
    const lines = docLines(2000);
    const before = lines.join("\n");
    const after = lines
      .map((line) => line.replace("Login", "Log in"))
      .join("\n");
    expectFasterThan(() => {
      findWordChanges(before, after);
    }, 3000);
    expect(findWordChanges(before, after)).toEqual({ kind: "too-different" });
  });

  it("stops comparing a block of unrelated words at the word limit", () => {
    const words = (prefix: string): string =>
      Array.from(
        { length: Math.floor((MAX_BLOCK_CHARS - 10) / 7) },
        (_, i) => `${prefix}${String(i).padStart(5, "0")}`,
      )
        .join(" ")
        .slice(0, MAX_BLOCK_CHARS);
    const before = words("a");
    const after = words("b");
    expect(before.length).toBeLessThanOrEqual(MAX_BLOCK_CHARS);
    expectFasterThan(() => {
      findWordChanges(before, after);
    }, 600);
    expect(findWordChanges(before, after)).toEqual({
      kind: "compared",
      changes: [],
      dropped: 1,
    });
  });

  it("does not compare a block one character over the limit", () => {
    const before = "a ".repeat(MAX_BLOCK_CHARS / 2 + 1);
    const result = findWordChanges(before, "b");
    expect(result).toEqual({ kind: "compared", changes: [], dropped: 1 });
  });

  it("handles a 1 MiB line with no spaces", () => {
    const before = repeatToSize("abcdefgh", MIB);
    const after = `x${before.slice(1)}`;
    expectFasterThan(() => {
      findWordChanges(before, after);
    }, 3000);
    expect(findWordChanges(before, after)).toEqual({
      kind: "compared",
      changes: [],
      dropped: 1,
    });
  });

  it("handles a 1 MiB run of punctuation", () => {
    const before = repeatToSize(".,;:!?-", MIB);
    const after = `x${before.slice(1)}`;
    expectFasterThan(() => {
      findWordChanges(before, after);
    }, 3000);
    expect(findWordChanges(before, after).kind).toBe("compared");
  });

  it("grows linearly on a long line with no spaces", () => {
    expectLinearTime({
      prepare: (size) => {
        const before = repeatToSize("abcdefgh", size);
        const after = `x${before.slice(1)}`;
        return () => findWordChanges(before, after);
      },
      probe: { size: 100_000, limitMs: 1000 },
      sizes: [100_000, 200_000, 400_000],
      smallLimitMs: 1000,
      largeLimitMs: 2000,
      slack: 4,
      floorMs: 1000,
    });
  });
});

describe("findWordChanges white space", () => {
  it("drops a 1 MiB run of mixed spaces and tabs", () => {
    const run = repeatToSize(" \t \t\t  ", MIB);
    const before = `a${run}b`;
    expectFasterThan(() => {
      findWordChanges(before, "a b");
    }, 3000);
    // The block is over the block limit, so it is counted, not collapsed.
    expect(findWordChanges(before, "a b")).toEqual({
      kind: "compared",
      changes: [],
      dropped: 1,
    });
  });

  // A guard: a 20,000-character block can't make a quadratic collapse slow
  // enough to catch safely, so this checks the result and gross slowness only.
  it("collapses the largest run of white space a block can hold", () => {
    const run = repeatToSize(" \t \t\t  ", MAX_BLOCK_CHARS - 10);
    const before = `a x${run}y b`;
    expectFasterThan(() => {
      findWordChanges(before, "a b");
    }, 200);
    expect(findWordChanges(before, "a b")).toEqual({
      kind: "compared",
      changes: [
        {
          before: "x y",
          after: "",
          line: 1,
          inCode: false,
          inMarkup: false,
          nextToPrevious: false,
        },
      ],
      dropped: 0,
    });
  });
});

describe("findWordChanges odd input", () => {
  it("never throws for NUL bytes, lone surrogates and big empty sides", () => {
    const lone = String.fromCharCode(0xdc00);
    const inputs = [
      "",
      "\u0000",
      lone,
      `a${lone}\u0000b`,
      "\r",
      "\r\n",
      "x".repeat(MIB / 4),
    ];
    for (const a of inputs) {
      for (const b of inputs) {
        expect(["compared", "too-different"]).toContain(
          findWordChanges(a, b).kind,
        );
      }
    }
  });

  it("keeps the line limit at the value the timing tests rely on", () => {
    expect(MAX_LINE_EDITS).toBe(800);
  });
});

describe("findWordChanges code marks timing", () => {
  it("grows linearly on a large edited doc with many inline spans", () => {
    expectLinearTime({
      prepare: (size) => {
        const lines = Array.from(
          { length: size },
          (_, i) => `Use \`run ${String(i)}\` and \`go\` to click Login now.`,
        );
        const before = lines.join("\n");
        const after = editEvery(lines, 5).join("\n");
        return () => findWordChanges(before, after);
      },
      probe: { size: 4000, limitMs: 1000 },
      sizes: [5000, 10_000, 20_000],
      smallLimitMs: 2000,
      largeLimitMs: 3000,
      slack: 4,
      floorMs: 1000,
    });
  });
});
