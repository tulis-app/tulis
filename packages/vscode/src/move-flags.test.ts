import { expectLinearTime } from "@tulis/testkit";
import { describe, expect, it } from "vitest";
import { moveFlags, textChanges, type TextChange } from "./move-flags.js";
import type { PageFlag, PagePlace } from "./worker/messages.js";

type Span = readonly [
  startLine: number,
  startCharacter: number,
  endLine: number,
  endCharacter: number,
];

function range([line, character, endLine, endCharacter]: Span): {
  start: PagePlace;
  end: PagePlace;
} {
  return {
    start: { line, character },
    end: { line: endLine, character: endCharacter },
  };
}

function flag(span: Span, level: PageFlag["level"] = "strong"): PageFlag {
  return { level, ...range(span) };
}

function edit(span: Span, text: string): TextChange {
  return { range: range(span), text };
}

/** A change on the flag's line, between two characters. */
function on(start: number, end: number, text: string): TextChange {
  return edit([1, start, 1, end], text);
}

// One flag on line 1, from character 4 to character 12.
const ONE: Span = [1, 4, 1, 12];

type Row = readonly [string, TextChange, Span | "same" | "dropped"];

const BEFORE: readonly Row[] = [
  ["a line added above", edit([0, 0, 0, 0], "new\n"), [2, 4, 2, 12]],
  ["a line removed above", edit([0, 0, 1, 0], ""), [0, 4, 0, 12]],
  ["\\r\\n lines added above", edit([0, 0, 0, 0], "a\r\nb\r\n"), [3, 4, 3, 12]],
  ["\\r lines added above", edit([0, 0, 0, 0], "a\rb\r"), [3, 4, 3, 12]],
  ["text added on the same line", on(0, 0, "ab "), [1, 7, 1, 15]],
  ["text removed on the same line", on(0, 2, ""), [1, 2, 1, 10]],
  ["a line break on the same line", on(2, 2, "\n"), [2, 2, 2, 10]],
  ["a \\r\\n on the same line", on(2, 2, "x\r\nyz"), [2, 4, 2, 12]],
  ["joining the line above", edit([0, 5, 1, 0], ""), [0, 9, 0, 17]],
  ["a change across lines", edit([0, 1, 1, 2], "xyz"), [0, 6, 0, 14]],
  ["text of the same length", on(0, 2, "zz"), "same"],
];

const AFTER: readonly Row[] = [
  ["text later on the line", on(14, 14, "x"), "same"],
  ["a removal later on the line", on(13, 20, ""), "same"],
  ["lines added below", edit([2, 0, 2, 0], "a\nb\n"), "same"],
  ["lines removed below", edit([2, 0, 4, 0], ""), "same"],
];

const INSIDE: readonly Row[] = [
  ["a letter typed inside", on(6, 6, "x"), "dropped"],
  ["a space typed inside", on(6, 6, " "), "dropped"],
  ["a line break typed inside", on(6, 6, "\n"), "dropped"],
  ["a letter removed inside", on(6, 7, ""), "dropped"],
  ["the first letter removed", on(4, 5, ""), "dropped"],
  ["the last letter removed", on(11, 12, ""), "dropped"],
  ["a change over the start", on(2, 6, ""), "dropped"],
  ["a change over the end", on(10, 14, "zz"), "dropped"],
  ["the flagged text replaced", on(4, 12, "other"), "dropped"],
  ["the whole page replaced", edit([0, 0, 9, 0], "new page\n"), "dropped"],
];

const AT_THE_END: readonly Row[] = [
  ["a letter", on(12, 12, "s"), "dropped"],
  ["a full stop", on(12, 12, "."), "dropped"],
  ["a full stop and a space", on(12, 12, ". "), "dropped"],
  ["a space", on(12, 12, " "), "same"],
  ["a tab", on(12, 12, "\t"), "same"],
  ["a line break", on(12, 12, "\n"), "same"],
  ["a \\r\\n break", on(12, 12, "\r\n"), "same"],
  ["a space and a word", on(12, 12, " and"), "same"],
  ["a removal next to it", on(12, 14, ""), "same"],
  ["a line joined after it", edit([1, 12, 2, 0], ""), "same"],
  ["next text replaced by a full stop", on(12, 13, "."), "dropped"],
  ["next text replaced by a space", on(12, 13, " x"), "same"],
];

const AT_THE_START: readonly Row[] = [
  ["a letter", on(4, 4, "a"), "dropped"],
  ["a full stop", on(4, 4, "."), "dropped"],
  ["a space and a letter", on(4, 4, " a"), "dropped"],
  ["a space", on(4, 4, " "), [1, 5, 1, 13]],
  ["a line break", on(4, 4, "\n"), [2, 0, 2, 8]],
  ["a \\r\\n break", on(4, 4, "\r\n"), [2, 0, 2, 8]],
  ["a word and a space", on(4, 4, "an "), [1, 7, 1, 15]],
  ["a removal next to it", on(2, 4, ""), [1, 2, 1, 10]],
  ["earlier text replaced by a letter", on(2, 4, "ab"), "dropped"],
  ["earlier text replaced by spaced text", on(2, 4, "abc "), [1, 6, 1, 14]],
];

describe.each([
  ["a change before a flag", BEFORE],
  ["a change after a flag", AFTER],
  ["a change inside a flag", INSIDE],
  ["typing at the end of a flag", AT_THE_END],
  ["typing at the start of a flag", AT_THE_START],
])("moveFlags, %s", (_group, rows) => {
  it.each(rows)("handles %s", (_name, change, expected) => {
    const flags = [flag(ONE, "hint")];
    const result = moveFlags(flags, [change]);
    if (expected === "same") expect(result).toBe(flags);
    else if (expected === "dropped") expect(result).toEqual([]);
    else expect(result).toEqual([flag(expected, "hint")]);
  });
});

describe("moveFlags", () => {
  // From line 1, character 4 to line 3, character 2.
  const LONG: Span = [1, 4, 3, 2];

  const longRows: readonly Row[] = [
    ["lines added above", edit([0, 0, 0, 0], "\n\n"), [3, 4, 5, 2]],
    ["text before its start", edit([1, 0, 1, 0], "ab"), [1, 6, 3, 2]],
    ["a line added inside", edit([2, 0, 2, 0], "\n"), "dropped"],
    ["text after its end", edit([3, 4, 3, 4], "x"), "same"],
    ["a line break at its end", edit([3, 2, 3, 2], "\n"), "same"],
    ["a letter at its end", edit([3, 2, 3, 2], "x"), "dropped"],
  ];

  it.each(longRows)("handles %s, across lines", (_name, change, expected) => {
    const flags = [flag(LONG)];
    const result = moveFlags(flags, [change]);
    if (expected === "same") expect(result).toBe(flags);
    else if (expected === "dropped") expect(result).toEqual([]);
    else expect(result).toEqual([flag(expected)]);
  });

  it("returns the same array for an event with no changes", () => {
    const flags = [flag(ONE)];
    expect(moveFlags(flags, [])).toBe(flags);
  });

  it("keeps the flags it did not move as they were", () => {
    const flags = [flag([0, 0, 0, 3]), flag(ONE)];
    const result = moveFlags(flags, [on(0, 0, "a ")]);
    expect(result).toEqual([flag([0, 0, 0, 3]), flag([1, 6, 1, 14])]);
    expect(result[0]).toBe(flags[0]);
  });

  const several = [
    edit([0, 0, 0, 0], "title\n"),
    on(0, 0, "a "),
    on(6, 7, "x"),
    edit([2, 1, 2, 1], "\r\n\r\n"),
  ];

  it.each([
    ["first to last", several],
    ["last to first", [...several].reverse()],
  ])("takes several changes listed %s", (_order, changes) => {
    const flags = [
      flag([0, 0, 0, 5]),
      flag([1, 1, 1, 3]),
      flag([1, 5, 1, 9]),
      flag([1, 10, 1, 14], "hint"),
      flag([2, 3, 2, 6]),
    ];
    expect(moveFlags(flags, changes)).toEqual([
      flag([1, 0, 1, 5]),
      flag([2, 3, 2, 5]),
      flag([2, 12, 2, 16], "hint"),
      flag([5, 2, 5, 5]),
    ]);
  });

  it("takes two insertions in one place, the last one listed first", () => {
    const changes = [on(4, 4, "b "), on(4, 4, "a\n")];
    expect(moveFlags([flag(ONE)], changes)).toEqual([flag([2, 2, 2, 10])]);
  });

  const meeting = [on(2, 2, "z\n"), on(2, 3, "yy")];

  it.each([
    ["first to last", meeting],
    ["last to first", [...meeting].reverse()],
  ])("puts new text before a replacement, listed %s", (_order, changes) => {
    expect(moveFlags([flag(ONE)], changes)).toEqual([flag([2, 3, 2, 11])]);
  });

  const LEFT = flag([1, 0, 1, 5]);
  const RIGHT = flag([1, 5, 1, 9]);

  it.each([
    ["a letter", "x", []],
    ["a space", " ", [LEFT, flag([1, 6, 1, 10])]],
    ["a line break", "\n", [LEFT, flag([2, 0, 2, 4])]],
    ["a space and a letter", " x", [LEFT]],
    ["a letter and a space", "x ", [flag([1, 7, 1, 11])]],
  ])("handles %s between two touching flags", (_name, text, expected) => {
    expect(moveFlags([LEFT, RIGHT], [on(5, 5, text)])).toEqual(expected);
  });

  it("treats flags inside other flags one by one", () => {
    const sentence = flag([1, 0, 1, 30], "hint");
    const word = flag([1, 20, 1, 24]);
    expect(moveFlags([sentence, word], [on(3, 3, "ab")])).toEqual([
      flag([1, 22, 1, 26]),
    ]);
  });
});

describe("textChanges", () => {
  // A page of two lines, the second five characters long, replaced as a whole.
  const whole = edit([0, 0, 1, 5], "first\r\nagain");

  it("leaves out a change that only gives the page new line endings", () => {
    expect(textChanges([whole], true)).toEqual([]);
  });

  it.each([
    ["the line endings stayed", [whole], false],
    ["there is a second change", [whole, edit([3, 0, 3, 0], "x")], true],
    ["it starts below the top line", [edit([1, 0, 2, 0], "x\n")], true],
    ["it starts after the first character", [edit([0, 1, 0, 3], "ab")], true],
    ["it adds a line", [edit([0, 0, 1, 5], "a\nb\nagain")], true],
    ["it makes the last line longer", [edit([0, 0, 1, 5], "a\nlonger")], true],
    ["there is no change", [], true],
  ])("keeps the changes when %s", (_name, changes, endingsChanged) => {
    expect(textChanges(changes, endingsChanged)).toBe(changes);
  });
});

/** The same numbers on every run, from 0 up to but not including `limit`. */
function numbers(seed: number): (limit: number) => number {
  let state = seed;
  return (limit) => {
    state = (Math.imul(state, 48_271) >>> 0) % 2_147_483_647;
    return (state >>> 8) % limit;
  };
}

/** One character of a page. The tag follows it wherever it moves. */
interface Tagged {
  readonly tag: number;
  readonly value: string;
}

function placesOf(page: readonly Tagged[]): PagePlace[] {
  let line = 0;
  let character = 0;
  const places = [{ line, character }];
  for (const { value } of page) {
    if (value === "\n") {
      line += 1;
      character = 0;
    } else {
      character += 1;
    }
    places.push({ line, character });
  }
  return places;
}

interface Cut {
  readonly from: number;
  readonly to: number;
  readonly text: string;
}

const PIECES = ["a", "b", " ", ".", "\n", "\r\n", "\r"];

/** Random changes to a page that never overlap. */
function cuts(length: number, next: (limit: number) => number): Cut[] {
  const found: Cut[] = [];
  let at = next(8);
  while (at <= length) {
    const to = Math.min(length, at + (next(2) === 0 ? 0 : next(4)));
    const text = Array.from(
      { length: next(4) },
      () => PIECES[next(PIECES.length)] ?? "",
    ).join("");
    const empty = to === at && text === "";
    if (!empty) found.push({ from: at, to, text });
    // Two insertions in one place would have no set order.
    at = to + (to === at ? 1 : 0) + next(12);
  }
  return found;
}

function touched(cut: Cut, from: number, to: number): boolean {
  return (
    (cut.from < to && cut.to > from) ||
    (cut.from === to && /^\S/.test(cut.text)) ||
    (cut.to === from && /\S$/.test(cut.text))
  );
}

describe("moveFlags on random edits", () => {
  it("agrees with following each character", () => {
    const next = numbers(7);
    const seen = { dropped: 0, moved: 0, unchanged: 0 };
    for (let round = 0; round < 3000; round += 1) {
      let tag = 0;
      const tagged = (value: string): Tagged => ({ tag: tag++, value });
      const page = Array.from({ length: 5 + next(60) }, () =>
        tagged(["a", "b", " ", ".", "\n"][next(5)] ?? ""),
      );
      const places = placesOf(page);
      const place = (offset: number): PagePlace =>
        places[offset] ?? { line: -1, character: -1 };
      const marks = Array.from({ length: 1 + next(6) }, () => {
        const from = next(page.length);
        const to = from + 1 + next(Math.min(10, page.length - from));
        return { from, to };
      });
      const flags: PageFlag[] = marks.map(({ from, to }) => ({
        level: "strong",
        start: place(from),
        end: place(to),
      }));
      const made = cuts(page.length, next);

      const after = [...page];
      for (const cut of [...made].reverse()) {
        const inserted = Array.from(cut.text.replace(/\r\n|\r/g, "\n"), tagged);
        after.splice(cut.from, cut.to - cut.from, ...inserted);
      }
      const newPlaces = placesOf(after);
      const indexOf = new Map(after.map((item, index) => [item.tag, index]));
      const expected = marks.flatMap(({ from, to }) => {
        if (made.some((cut) => touched(cut, from, to))) return [];
        const start = indexOf.get(from) ?? -1;
        const last = indexOf.get(to - 1) ?? -1;
        return [
          {
            level: "strong",
            start: newPlaces[start],
            end: newPlaces[last + 1],
          },
        ];
      });

      const changes = made.map((cut) => ({
        range: { start: place(cut.from), end: place(cut.to) },
        text: cut.text,
      }));
      // Listed in any order.
      const turn = next(changes.length + 1);
      const listed = [...changes.slice(turn), ...changes.slice(0, turn)];
      if (next(2) === 0) listed.reverse();

      const result = moveFlags(flags, listed);
      expect(result).toEqual(expected);

      seen.dropped += flags.length - result.length;
      if (result === flags) seen.unchanged += 1;
      else seen.moved += result.length;
    }
    expect(seen.dropped).toBeGreaterThan(1000);
    expect(seen.moved).toBeGreaterThan(1000);
    expect(seen.unchanged).toBeGreaterThan(20);
  });
});

describe("moveFlags speed", () => {
  it(
    "takes linear time for many flags and many changes",
    { timeout: 30_000 },
    () => {
      expectLinearTime({
        prepare: (size) => {
          const lines = Array.from({ length: size }, (_, line) => line);
          const flags = lines.map((line) => flag([line, 4, line, 8]));
          const changes = lines.map((line) => edit([line, 0, line, 0], "x "));
          changes.reverse();
          return () => moveFlags(flags, changes);
        },
        probe: { size: 8000, limitMs: 400 },
        sizes: [4000, 32_000],
        smallLimitMs: 150,
        largeLimitMs: 900,
        slack: 4,
        // Room for a busy machine; comparing every pair takes seconds here.
        floorMs: 400,
      });
    },
  );
});
