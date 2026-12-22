import { describe, expect, it } from "vitest";
import { applyStatsEvent } from "./apply-stats-event.js";
import type { LocalStats, StatsEvent } from "./stats-model.js";

const DAY = "2026-03-10";
const SHIPPED: ReadonlySet<string> = new Set([
  "term.sign-in",
  "heading.case.h1",
]);
const NONE = { strong: 0, hint: 0, fixed: 0, dismissed: 0 };

const EMPTY: LocalStats = {
  firstDay: DAY,
  lastDay: DAY,
  daysUsed: 1,
  checkRuns: 0,
  pagesChecked: 0,
  pagesWithoutFlags: 0,
  fixPreviews: 0,
  fixesSaved: 0,
  pairsAccepted: 0,
  pairsRejected: 0,
  lastIndex: undefined,
  checks: new Map(),
  teamGroups: NONE,
};

function apply(
  event: StatsEvent,
  stats?: LocalStats,
  day: string = DAY,
): LocalStats {
  return applyStatsEvent(stats, event, { day, shippedChecks: SHIPPED });
}

describe("applyStatsEvent", () => {
  it("records the last index with a whole number of milliseconds", () => {
    expect(apply({ kind: "index", elapsedMs: 12.6, docs: 40 })).toEqual({
      ...EMPTY,
      lastIndex: { elapsedMs: 13, docs: 40 },
    });
  });

  it.each([-5, Number.NaN])("records %s milliseconds as 0", (elapsedMs) => {
    expect(apply({ kind: "index", elapsedMs, docs: 1 }).lastIndex).toEqual({
      elapsedMs: 0,
      docs: 1,
    });
  });

  it("counts a check run, its pages and its flags", () => {
    const stats = apply({
      kind: "check",
      pages: [
        [
          { check: "term.sign-in", level: "strong" },
          { check: "term.sign-in", level: "hint" },
          { check: "term.sign-in", level: "strong" },
          { check: "heading.case.h1", level: "hint" },
        ],
        [],
        [],
      ],
    });
    expect(stats).toEqual({
      ...EMPTY,
      checkRuns: 1,
      pagesChecked: 3,
      pagesWithoutFlags: 2,
      checks: new Map([
        ["term.sign-in", { ...NONE, strong: 2, hint: 1 }],
        ["heading.case.h1", { ...NONE, hint: 1 }],
      ]),
    });
  });

  it("counts a check run with no pages", () => {
    expect(apply({ kind: "check", pages: [] })).toEqual({
      ...EMPTY,
      checkRuns: 1,
    });
  });

  it("counts a fix preview", () => {
    expect(apply({ kind: "fix-preview" })).toEqual({
      ...EMPTY,
      fixPreviews: 1,
    });
  });

  it("counts a saved fix and what it fixed", () => {
    const stats = apply({
      kind: "fix-saved",
      fixedByCheck: new Map([["term.sign-in", 3]]),
    });
    expect(stats).toEqual({
      ...EMPTY,
      fixesSaved: 1,
      checks: new Map([["term.sign-in", { ...NONE, fixed: 3 }]]),
    });
  });

  it("counts a dismissal", () => {
    expect(apply({ kind: "dismiss", check: "term.sign-in" })).toEqual({
      ...EMPTY,
      checks: new Map([["term.sign-in", { ...NONE, dismissed: 1 }]]),
    });
  });

  it("counts accepted and rejected pairs", () => {
    const stats = apply(
      { kind: "pair-rejected" },
      apply({ kind: "pair-accepted" }),
    );
    expect(stats).toEqual({ ...EMPTY, pairsAccepted: 1, pairsRejected: 1 });
  });

  it("keeps only counts for a name that does not ship with Tulis", () => {
    let stats = apply({
      kind: "check",
      pages: [
        [
          { check: "term.acme-cloud", level: "strong" },
          { check: "term.other-team", level: "hint" },
        ],
      ],
    });
    stats = apply(
      {
        kind: "fix-saved",
        fixedByCheck: new Map([["term.acme-cloud", 2]]),
      },
      stats,
    );
    stats = apply({ kind: "dismiss", check: "term.acme-cloud" }, stats);
    expect(stats.checks).toEqual(new Map());
    expect(stats.teamGroups).toEqual({
      strong: 1,
      hint: 1,
      fixed: 2,
      dismissed: 1,
    });
  });

  it("does not change the stats it was given", () => {
    const before = apply({ kind: "dismiss", check: "term.sign-in" });
    const copy = structuredClone(before);
    apply({ kind: "dismiss", check: "term.sign-in" }, before);
    expect(before).toEqual(copy);
  });

  it("stops at the largest safe whole number", () => {
    const full: LocalStats = {
      ...EMPTY,
      fixPreviews: Number.MAX_SAFE_INTEGER,
      checks: new Map([
        ["term.sign-in", { ...NONE, fixed: Number.MAX_SAFE_INTEGER - 1 }],
      ]),
    };
    expect(apply({ kind: "fix-preview" }, full).fixPreviews).toBe(
      Number.MAX_SAFE_INTEGER,
    );
    const fixed = apply(
      { kind: "fix-saved", fixedByCheck: new Map([["term.sign-in", 5]]) },
      full,
    );
    expect(fixed.checks.get("term.sign-in")?.fixed).toBe(
      Number.MAX_SAFE_INTEGER,
    );
  });

  it("stops every count at the largest safe whole number", () => {
    const most = Number.MAX_SAFE_INTEGER;
    const allMost = { strong: most, hint: most, fixed: most, dismissed: most };
    const full: LocalStats = {
      ...EMPTY,
      daysUsed: most,
      checkRuns: most,
      pagesChecked: most,
      pagesWithoutFlags: most,
      fixPreviews: most,
      fixesSaved: most,
      pairsAccepted: most,
      pairsRejected: most,
      lastIndex: { elapsedMs: most, docs: most },
      checks: new Map([["term.sign-in", allMost]]),
      teamGroups: allMost,
    };
    const names = ["term.sign-in", "term.acme-cloud"];
    const events: readonly StatsEvent[] = [
      { kind: "index", elapsedMs: Infinity, docs: Infinity },
      {
        kind: "check",
        pages: [
          [],
          names.flatMap((check) => [
            { check, level: "strong" as const },
            { check, level: "hint" as const },
          ]),
        ],
      },
      { kind: "fix-preview" },
      {
        kind: "fix-saved",
        fixedByCheck: new Map(names.map((name) => [name, most])),
      },
      ...names.map((check) => ({ kind: "dismiss" as const, check })),
      { kind: "pair-accepted" },
      { kind: "pair-rejected" },
    ];
    const later = "2026-03-11";
    let stats = full;
    for (const event of events) stats = apply(event, stats, later);
    expect(stats).toEqual({ ...full, lastDay: later });
  });
});

describe("applyStatsEvent days", () => {
  const preview: StatsEvent = { kind: "fix-preview" };

  it.each([
    ["the same day", DAY, DAY, 1],
    ["a later day", "2026-03-12", "2026-03-12", 2],
    ["an earlier day", "2026-03-01", DAY, 1],
  ])("handles %s", (_name, day, lastDay, daysUsed) => {
    const stats = apply(preview, apply(preview), day);
    expect(stats).toMatchObject({ firstDay: DAY, lastDay, daysUsed });
  });

  it("counts a day across a year end", () => {
    const stats = apply(
      preview,
      apply(preview, undefined, "2026-12-31"),
      "2027-01-01",
    );
    expect(stats).toMatchObject({
      firstDay: "2026-12-31",
      lastDay: "2027-01-01",
      daysUsed: 2,
    });
  });
});
