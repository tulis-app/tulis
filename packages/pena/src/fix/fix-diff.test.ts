import { expectLinearTime } from "@tulis/testkit";
import { diffArrays } from "diff";
import { describe, expect, it } from "vitest";
import { MAX_EDIT_LENGTH } from "../checker/changed-lines.js";
import { fixDiffHunks } from "./fix-diff.js";
import type { FixHunk } from "./fix-model.js";

const BOM = String.fromCodePoint(0xfeff);

describe("fixDiffHunks", () => {
  it("gives one hunk for one changed line", () => {
    expect(fixDiffHunks("a\nlog in\nc\n", "a\nsign in\nc\n")).toEqual([
      { beforeStart: 2, before: ["log in"], afterStart: 2, after: ["sign in"] },
    ]);
  });

  it("gives two hunks for two separate changed lines", () => {
    const hunks = fixDiffHunks("a\nb\nc\nd\ne\n", "a\nB\nc\nD\ne\n");
    expect(hunks).toEqual([
      { beforeStart: 2, before: ["b"], afterStart: 2, after: ["B"] },
      { beforeStart: 4, before: ["d"], afterStart: 4, after: ["D"] },
    ]);
  });

  it("strips carriage returns", () => {
    expect(fixDiffHunks("a\r\nb\r\n", "a\r\nB\r\n")).toEqual([
      { beforeStart: 2, before: ["b"], afterStart: 2, after: ["B"] },
    ]);
  });

  it("handles a last line with no line ending", () => {
    expect(fixDiffHunks("a\nb", "a\nB")).toEqual([
      { beforeStart: 2, before: ["b"], afterStart: 2, after: ["B"] },
    ]);
  });

  it("leaves the byte order mark out of the first line", () => {
    expect(fixDiffHunks(`${BOM}log\nb\n`, `${BOM}sign\nb\n`)).toEqual([
      { beforeStart: 1, before: ["log"], afterStart: 1, after: ["sign"] },
    ]);
  });

  it("gives no hunks for equal text", () => {
    expect(fixDiffHunks("a\nb\n", "a\nb\n")).toEqual([]);
  });

  it("numbers an insertion by the line it goes before", () => {
    expect(fixDiffHunks("a\nc\n", "a\nb\nc\n")).toEqual([
      { beforeStart: 2, before: [], afterStart: 2, after: ["b"] },
    ]);
  });

  it("adds no empty line when only the final line ending changes", () => {
    expect(fixDiffHunks("a\nb", "a\nB\n")).toEqual([
      { beforeStart: 2, before: ["b"], afterStart: 2, after: ["B"] },
    ]);
  });
});

/** The hunks of the library's comparison with no limit on the edits. */
function unlimitedHunks(before: string, after: string): FixHunk[] {
  const toLines = (text: string): string[] => {
    const lines = text.replace(BOM, "").split(/\r?\n/);
    if (lines.at(-1) === "") lines.pop();
    return lines;
  };
  const hunks: FixHunk[] = [];
  let beforeLine = 1;
  let afterLine = 1;
  let run: { beforeStart: number; afterStart: number } | undefined;
  let taken: string[] = [];
  let put: string[] = [];
  const close = (): void => {
    if (run !== undefined) hunks.push({ ...run, before: taken, after: put });
    run = undefined;
    taken = [];
    put = [];
  };
  for (const part of diffArrays(toLines(before), toLines(after))) {
    if (!part.added && !part.removed) close();
    else run ??= { beforeStart: beforeLine, afterStart: afterLine };
    if (part.removed) taken = taken.concat(part.value);
    if (part.added) put = put.concat(part.value);
    if (!part.added) beforeLine += part.value.length;
    if (!part.removed) afterLine += part.value.length;
  }
  close();
  return hunks;
}

/** Whole numbers below `bound`, the same on every run. */
function randomNumbers(seed: number): (bound: number) => number {
  let state = seed;
  return (bound) => {
    state = (state * 48_271) % 2_147_483_647;
    return state % bound;
  };
}

/** The lines as a page: either line ending, with or without the ends. */
function asPage(lines: readonly string[], shape: number): string {
  const ending = shape % 2 === 0 ? "\n" : "\r\n";
  const start = shape % 4 < 2 ? "" : BOM;
  return `${start}${lines.join(ending)}${shape % 8 < 4 ? ending : ""}`;
}

describe("fixDiffHunks against a comparison with no limit", () => {
  it("is the same for small edits with repeated lines", () => {
    const random = randomNumbers(7);
    const words = ["", "a", "b", "c", "log in", "login"];
    for (let round = 0; round < 500; round += 1) {
      const lines = Array.from(
        { length: 1 + random(12) },
        () => words[random(words.length)] ?? "",
      );
      const fixed = lines.map((line) =>
        random(3) === 0 ? (words[random(words.length)] ?? "") : line,
      );
      const before = asPage(lines, round);
      const after = asPage(fixed, round);
      expect(fixDiffHunks(before, after)).toEqual(
        unlimitedHunks(before, after),
      );
    }
  });

  it("is the same past the limit when no line is repeated", () => {
    const random = randomNumbers(11);
    for (let shape = 0; shape < 8; shape += 1) {
      const lines = Array.from({ length: 2000 }, (_, i) => `line ${String(i)}`);
      // The first and last lines change, and many lines next to each other.
      const fixed = lines.map((line, i) =>
        i === 0 || i === lines.length - 1 || random(2) === 0
          ? `fixed ${String(i)}`
          : line,
      );
      const changed = fixed.filter((line, i) => line !== lines[i]).length;
      expect(2 * changed).toBeGreaterThan(MAX_EDIT_LENGTH);
      const before = asPage(lines, shape);
      const after = asPage(fixed, shape);
      expect(fixDiffHunks(before, after)).toEqual(
        unlimitedHunks(before, after),
      );
    }
  });

  it("pairs lines the same way when a fix makes two lines equal", () => {
    expect(fixDiffHunks("a login\na log in\n", "a log in\na log in\n")).toEqual(
      unlimitedHunks("a login\na log in\n", "a log in\na log in\n"),
    );
  });
});

describe("fixDiffHunks past the limit", () => {
  const numbered = (word: string, count: number): string[] =>
    Array.from({ length: count }, (_, i) => `${word} ${String(i)}`);
  const page = (lines: readonly string[]): string => `${lines.join("\n")}\n`;

  it("gives one hunk from the first to the last differing line", () => {
    const old = numbered("old", MAX_EDIT_LENGTH);
    const fixed = numbered("new", MAX_EDIT_LENGTH - 1);
    const before = page(["top", ...old, "end"]);
    const after = page(["top", ...fixed, "end"]);
    expect(fixDiffHunks(before, after)).toEqual([
      { beforeStart: 2, before: old, afterStart: 2, after: fixed },
    ]);
  });

  it("pairs line with line when no line is added or lost", () => {
    const count = MAX_EDIT_LENGTH;
    const before = "You login first.\n\n".repeat(count);
    const after = "You log in first.\n\n".repeat(count);
    expect(fixDiffHunks(before, after)).toEqual(
      Array.from({ length: count }, (_, i) => ({
        beforeStart: 2 * i + 1,
        before: ["You login first."],
        afterStart: 2 * i + 1,
        after: ["You log in first."],
      })),
    );
  });

  it("counts no line twice when one page holds the other", () => {
    const long = Array.from({ length: MAX_EDIT_LENGTH + 200 }, () => "x");
    const short = long.slice(0, 100);
    expect(fixDiffHunks(page(long), page(short))).toEqual([
      { beforeStart: 101, before: long.slice(100), afterStart: 101, after: [] },
    ]);
  });
});

describe("fixDiffHunks with many fixes", () => {
  it.each([
    ["keeps its lines", 0],
    ["loses a line", 1],
  ])(
    "grows with the size of a page that %s",
    { timeout: 60_000 },
    (_name, lost) => {
      expectLinearTime({
        prepare: (size) => {
          const before = "You login first.\n\n".repeat(size);
          const after = "You log in first.\n\n".repeat(size).slice(lost && 18);
          return () => fixDiffHunks(before, after);
        },
        // Giving up at the edit limit costs about the same at every size. With
        // no limit, the probe size alone takes several seconds.
        probe: { size: 2000, limitMs: 2000 },
        sizes: [4000, 16_000],
        smallLimitMs: 2000,
        largeLimitMs: 4000,
        slack: 3,
        floorMs: 2000,
      });
    },
  );
});
