import { describe, expect, it } from "vitest";
import type { IgnoredRange } from "../markdown/ignored-ranges.js";
import { dropIgnoredObservations } from "./check-ignores.js";
import type { Observation } from "./observation.js";

function obs(dimension: string, start: number, end: number): Observation {
  return { dimension, value: "v", range: { start, end }, line: 1, text: "t" };
}

function ignore(start: number, end: number, ...checks: string[]): IgnoredRange {
  return { start, end, checks, kind: "next", reason: undefined, line: 1 };
}

function kept(
  observations: Observation[],
  ranges: IgnoredRange[],
): Observation[] {
  return dropIgnoredObservations(observations, ranges);
}

describe("dropIgnoredObservations", () => {
  it("drops an overlapping observation whose check is named", () => {
    expect(kept([obs("a.b", 12, 15)], [ignore(10, 20, "a.b")])).toEqual([]);
    expect(kept([obs("a.b", 0, 100)], [ignore(10, 20, "a.b")])).toEqual([]);
    expect(kept([obs("a.b", 12, 15)], [ignore(0, 100, "a.b")])).toEqual([]);
  });

  it("keeps it when the check differs", () => {
    const list = [obs("a.b", 12, 15)];
    expect(kept(list, [ignore(10, 20, "a.c")])).toEqual(list);
  });

  it("matches the whole ID, not a prefix", () => {
    const list = [obs("heading.case.h2plus", 12, 15)];
    expect(kept(list, [ignore(10, 20, "heading.case")])).toEqual(list);
    expect(kept(list, [ignore(10, 20, "heading.case.h2plus.x")])).toEqual(list);
  });

  it("keeps observations whose range only touches the ignore range", () => {
    const list = [obs("a.b", 5, 10), obs("a.b", 20, 25)];
    expect(kept(list, [ignore(10, 20, "a.b")])).toEqual(list);
  });

  it("drops partial overlaps on both sides", () => {
    const list = [obs("a.b", 5, 11), obs("a.b", 19, 25)];
    expect(kept(list, [ignore(10, 20, "a.b")])).toEqual([]);
  });

  it("drops an empty observation at the range start and keeps it at the end", () => {
    const atStart = obs("a.b", 10, 10);
    const atEnd = obs("a.b", 20, 20);
    const inside = obs("a.b", 15, 15);
    const before = obs("a.b", 9, 9);
    expect(
      kept([before, atStart, inside, atEnd], [ignore(10, 20, "a.b")]),
    ).toEqual([before, atEnd]);
  });

  it("handles several IDs in one range", () => {
    const list = [obs("a.b", 12, 15), obs("c.d", 12, 15), obs("e.f", 12, 15)];
    expect(kept(list, [ignore(10, 20, "a.b", "c.d")])).toEqual([list[2]]);
  });

  it("handles a repeated ID in one range", () => {
    expect(kept([obs("a.b", 12, 15)], [ignore(10, 20, "a.b", "a.b")])).toEqual(
      [],
    );
  });

  it("handles overlapping and nested ranges of one ID", () => {
    const ranges = [
      ignore(50, 60, "a.b"),
      ignore(10, 30, "a.b"),
      ignore(20, 40, "a.b"),
      ignore(12, 14, "a.b"),
    ];
    const list = [
      obs("a.b", 11, 12),
      obs("a.b", 35, 36),
      obs("a.b", 40, 45),
      obs("a.b", 55, 56),
      obs("a.b", 60, 61),
    ];
    expect(kept(list, ranges)).toEqual([list[2], list[4]]);
  });

  it.each([
    {
      name: "the gap between separate ranges",
      ranges: [ignore(10, 20, "a.b"), ignore(30, 40, "a.b")],
    },
    {
      name: "a gap that a range of another ID does not fill",
      ranges: [ignore(10, 30, "c.d"), ignore(40, 50, "a.b")],
    },
  ])("keeps $name", ({ ranges }) => {
    const list = [obs("a.b", 25, 28)];
    expect(kept(list, ranges)).toEqual(list);
  });

  it("drops every dimension for a range with no checks", () => {
    expect(
      kept(
        [obs("a.b", 12, 15), obs("c.d", 12, 15), obs("c.d", 30, 31)],
        [ignore(10, 20)],
      ),
    ).toEqual([obs("c.d", 30, 31)]);
  });

  it("keeps the order of what remains", () => {
    const list = [
      obs("a.b", 1, 2),
      obs("c.d", 12, 13),
      obs("a.b", 14, 15),
      obs("a.b", 30, 31),
      obs("c.d", 40, 41),
    ];
    expect(kept(list, [ignore(10, 20, "a.b")])).toEqual([
      list[0],
      list[1],
      list[3],
      list[4],
    ]);
  });

  it("handles empty inputs and leaves the input alone", () => {
    expect(kept([], [])).toEqual([]);
    expect(kept([], [ignore(0, 10, "a.b")])).toEqual([]);
    const list = [obs("a.b", 1, 2)];
    const result = kept(list, []);
    expect(result).toEqual(list);
    expect(result).not.toBe(list);
    kept(list, [ignore(0, 10, "a.b")]);
    expect(list).toHaveLength(1);
  });
});
