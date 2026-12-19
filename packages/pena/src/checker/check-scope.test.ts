import { expectLinearTime } from "@tulis/testkit";
import { describe, expect, it } from "vitest";
import type { Observation } from "../extract/observation.js";
import type {
  CheckFlag,
  CheckOutcome,
  CheckVerdict,
  UndecidedCheck,
} from "./check-model.js";
import { limitToChangedLines } from "./check-scope.js";
import type { ChangedLines } from "./scope-model.js";

const BOM = String.fromCodePoint(0xfeff);

function verdict(dimension: string): CheckVerdict {
  return {
    dimension,
    scope: { kind: "repo", reason: "no-doc-type" },
    decision: {
      dimension,
      status: "convention",
      winner: "a",
      totalObservations: 1,
      docs: 1,
      values: [],
      otherValues: 0,
      otherObservations: 0,
    },
  };
}

/** Line starts of a text, counting LF only. */
function starts(text: string): number[] {
  const result = [0];
  for (let i = 0; i < text.length; i += 1) {
    if (text[i] === "\n") result.push(i + 1);
  }
  return result;
}

const NAMES = ["aaa", "bbb", "ccc", "ddd", "eee", "fff"];
const LF_TEXT = NAMES.join("\n") + "\n";
const CRLF_TEXT = NAMES.join("\r\n") + "\r\n";

/** An observation from the start of `fromLine` to `length` characters on. */
function obsAt(
  text: string,
  dimension: string,
  fromLine: number,
  length: number,
  value = "x",
): Observation {
  const start = starts(text)[fromLine - 1] ?? 0;
  return {
    dimension,
    value,
    range: { start, end: start + length },
    line: fromLine,
    text: "",
  };
}

function flag(observation: Observation): CheckFlag {
  return {
    observation,
    winner: "w",
    verdict: verdict(observation.dimension),
    confidence: { score: 0.5, level: "hint", inputs: [] },
  };
}

function undecided(...observations: Observation[]): UndecidedCheck {
  return {
    verdict: verdict(observations[0]?.dimension ?? "d"),
    observations,
  };
}

function outcomeOf(...observations: Observation[]): CheckOutcome {
  return {
    flags: observations.map(flag),
    noClearConvention: [],
    tooFewDocs: [],
  };
}

function changed(...lines: number[]): ChangedLines {
  return { kind: "changed", base: "b", lines: new Set(lines) };
}

function keptLines(outcome: CheckOutcome): number[] {
  return outcome.flags.map((entry) => entry.observation.line);
}

describe("limitToChangedLines", () => {
  it("keeps a flag on a changed line and drops one on an unchanged line", () => {
    const outcome = outcomeOf(
      obsAt(LF_TEXT, "a.b", 2, 3),
      obsAt(LF_TEXT, "a.b", 4, 3),
    );
    expect(
      keptLines(limitToChangedLines(outcome, LF_TEXT, changed(4))),
    ).toEqual([4]);
  });

  it("keeps a flag spanning lines 3 to 5 when only line 5 changed", () => {
    // From the start of line 3 to inside line 5.
    const outcome = outcomeOf(obsAt(LF_TEXT, "a.b", 3, 11));
    for (const line of [3, 4, 5]) {
      expect(
        keptLines(limitToChangedLines(outcome, LF_TEXT, changed(line))),
      ).toEqual([3]);
    }
    for (const line of [2, 6]) {
      expect(
        keptLines(limitToChangedLines(outcome, LF_TEXT, changed(line))),
      ).toEqual([]);
    }
  });

  it("does not reach the next line when the range ends at its start", () => {
    // Line 3 is "ccc\n" (4 characters), so end 12 is the start of line 4.
    const exact = outcomeOf(obsAt(LF_TEXT, "a.b", 3, 4));
    expect(keptLines(limitToChangedLines(exact, LF_TEXT, changed(4)))).toEqual(
      [],
    );
    expect(keptLines(limitToChangedLines(exact, LF_TEXT, changed(3)))).toEqual([
      3,
    ]);
    const oneMore = outcomeOf(obsAt(LF_TEXT, "a.b", 3, 5));
    expect(
      keptLines(limitToChangedLines(oneMore, LF_TEXT, changed(4))),
    ).toEqual([3]);
  });

  it("uses the start line for a zero-length range", () => {
    const outcome = outcomeOf(obsAt(LF_TEXT, "a.b", 3, 0));
    expect(
      keptLines(limitToChangedLines(outcome, LF_TEXT, changed(3))),
    ).toEqual([3]);
    expect(
      keptLines(limitToChangedLines(outcome, LF_TEXT, changed(2, 4))),
    ).toEqual([]);
  });

  it("drops shape. flags in changed mode, even on a changed line", () => {
    const outcome = outcomeOf(
      obsAt(LF_TEXT, "shape.sections", 3, 3),
      obsAt(LF_TEXT, "heading.case.h1", 3, 3),
    );
    const result = limitToChangedLines(outcome, LF_TEXT, changed(3));
    expect(result.flags.map((entry) => entry.observation.dimension)).toEqual([
      "heading.case.h1",
    ]);
  });

  it("changes nothing for new-file and whole-file", () => {
    const outcome = outcomeOf(
      obsAt(LF_TEXT, "shape.sections", 3, 3),
      obsAt(LF_TEXT, "a.b", 1, 3),
    );
    const newFile: ChangedLines = { kind: "new-file", base: "b" };
    const whole: ChangedLines = { kind: "whole-file", reason: "no-head" };
    expect(limitToChangedLines(outcome, LF_TEXT, newFile)).toBe(outcome);
    expect(limitToChangedLines(outcome, LF_TEXT, whole)).toBe(outcome);
  });

  it("drops every flag for an empty set of changed lines", () => {
    const outcome: CheckOutcome = {
      flags: [flag(obsAt(LF_TEXT, "a.b", 1, 3))],
      noClearConvention: [undecided(obsAt(LF_TEXT, "c.d", 2, 3))],
      tooFewDocs: [undecided(obsAt(LF_TEXT, "e.f", 3, 3))],
    };
    expect(limitToChangedLines(outcome, LF_TEXT, changed())).toEqual({
      flags: [],
      noClearConvention: [],
      tooFewDocs: [],
    });
  });

  it("filters the undecided lists and removes emptied entries", () => {
    const outcome: CheckOutcome = {
      flags: [],
      noClearConvention: [
        undecided(obsAt(LF_TEXT, "a.b", 1, 3), obsAt(LF_TEXT, "a.b", 2, 3)),
        undecided(obsAt(LF_TEXT, "c.d", 1, 3)),
        undecided(obsAt(LF_TEXT, "e.f", 2, 3)),
      ],
      tooFewDocs: [
        undecided(obsAt(LF_TEXT, "g.h", 5, 3), obsAt(LF_TEXT, "g.h", 2, 3)),
        undecided(obsAt(LF_TEXT, "shape.intro", 2, 3)),
      ],
    };
    const result = limitToChangedLines(outcome, LF_TEXT, changed(2));
    expect(
      result.noClearConvention.map((entry) => [
        entry.verdict.dimension,
        entry.observations.map((o) => o.line),
      ]),
    ).toEqual([
      ["a.b", [2]],
      ["e.f", [2]],
    ]);
    expect(
      result.tooFewDocs.map((entry) => [
        entry.verdict.dimension,
        entry.observations.map((o) => o.line),
      ]),
    ).toEqual([["g.h", [2]]]);
  });

  it("finds the same lines with a BOM and with CRLF line endings", () => {
    function run(text: string, source: string): number[] {
      const outcome = outcomeOf(
        obsAt(source, "a.b", 2, 3),
        // Spans lines 3 and 4.
        obsAt(source, "a.b", 3, source.includes("\r") ? 6 : 5),
        obsAt(source, "a.b", 6, 3),
      );
      return keptLines(limitToChangedLines(outcome, text, changed(4)));
    }
    expect(run(LF_TEXT, LF_TEXT)).toEqual([3]);
    // Offsets point into the text without its BOM.
    expect(run(BOM + LF_TEXT, LF_TEXT)).toEqual([3]);
    expect(run(CRLF_TEXT, CRLF_TEXT)).toEqual([3]);
    expect(run(BOM + CRLF_TEXT, CRLF_TEXT)).toEqual([3]);
  });

  it("keeps the order of flags and entries", () => {
    const outcome: CheckOutcome = {
      flags: [
        flag(obsAt(LF_TEXT, "z.z", 5, 3)),
        flag(obsAt(LF_TEXT, "a.a", 1, 3)),
        flag(obsAt(LF_TEXT, "m.m", 3, 3)),
      ],
      noClearConvention: [
        undecided(obsAt(LF_TEXT, "z.z", 5, 3), obsAt(LF_TEXT, "z.z", 1, 3)),
        undecided(obsAt(LF_TEXT, "a.a", 3, 3)),
      ],
      tooFewDocs: [],
    };
    const result = limitToChangedLines(outcome, LF_TEXT, changed(1, 3, 5));
    expect(keptLines(result)).toEqual([5, 1, 3]);
    expect(
      result.noClearConvention.map((entry) => entry.verdict.dimension),
    ).toEqual(["z.z", "a.a"]);
    expect(
      result.noClearConvention[0]?.observations.map((o) => o.line),
    ).toEqual([5, 1]);
  });

  it("does not change the input outcome", () => {
    const outcome: CheckOutcome = {
      flags: [
        flag(obsAt(LF_TEXT, "a.b", 1, 3)),
        flag(obsAt(LF_TEXT, "a.b", 2, 3)),
      ],
      noClearConvention: [
        undecided(obsAt(LF_TEXT, "c.d", 1, 3), obsAt(LF_TEXT, "c.d", 2, 3)),
      ],
      tooFewDocs: [],
    };
    const before = structuredClone(outcome);
    limitToChangedLines(outcome, LF_TEXT, changed(2));
    expect(outcome).toEqual(before);
  });

  it("lets an offset outside the text throw", () => {
    const outcome = outcomeOf(obsAt(LF_TEXT, "a.b", 1, 500));
    expect(() => limitToChangedLines(outcome, LF_TEXT, changed(1))).toThrow(
      RangeError,
    );
  });
});

describe("limitToChangedLines on long pages", () => {
  // Fails for SourceLines built per observation or a text scan per observation.
  // A linear scan of the changed lines per observation is cheap (under 50 ms at
  // 20,000) and passes: the binary search itself is only a guard.
  it("stays near linear in the number of observations", () => {
    expectLinearTime({
      prepare: (size) => {
        const text = Array.from(
          { length: size },
          (_, n) => "line " + String(n),
        ).join("\n");
        const lineStarts = starts(text);
        const observations: Observation[] = [];
        for (let n = 1; n <= size; n += 1) {
          const start = lineStarts[n - 1] ?? 0;
          observations.push({
            dimension: "a.b",
            value: "x",
            range: { start, end: start + 4 },
            line: n,
            text: "",
          });
        }
        const outcome: CheckOutcome = {
          flags: observations.map(flag),
          noClearConvention: [undecided(...observations)],
          tooFewDocs: [],
        };
        // Every other line is changed.
        const lines = new Set<number>();
        for (let n = 1; n <= size; n += 2) lines.add(n);
        const scope: ChangedLines = { kind: "changed", base: "b", lines };
        return () => limitToChangedLines(outcome, text, scope);
      },
      probe: { size: 6000, limitMs: 100 },
      sizes: [5000, 10_000, 20_000],
      smallLimitMs: 150,
      largeLimitMs: 600,
      slack: 4,
      floorMs: 300,
    });
  });
});
