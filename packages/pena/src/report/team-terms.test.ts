import { describe, expect, it } from "vitest";
import type { VariantGroup } from "../config/variants-types.js";
import type {
  DocTypeCounts,
  IndexCounts,
  ScopeCounts,
  ValueCount,
} from "../indexer/aggregate.js";
import { buildTeamTerms } from "./team-terms.js";

const SETTINGS = { threshold: 0.8, minDocs: 5 };

/** Value to [observations, docs]. */
type Values = Readonly<Record<string, readonly [number, number]>>;
/** Dimension to [docs in the dimension, values]. */
type Dimensions = Readonly<Record<string, readonly [number, Values]>>;

function scope(dimensions: Dimensions): ScopeCounts {
  const byName = new Map<string, Map<string, ValueCount>>();
  const dimensionDocs = new Map<string, number>();
  for (const [dimension, [docs, values]] of Object.entries(dimensions)) {
    const counts = new Map<string, ValueCount>();
    for (const [value, [observations, valueDocs]] of Object.entries(values)) {
      counts.set(value, {
        observations,
        docs: valueDocs,
        weight: observations,
      });
    }
    byName.set(dimension, counts);
    dimensionDocs.set(dimension, docs);
  }
  return { docs: 100, dimensions: byName, dimensionDocs };
}

function counts(
  repo: Dimensions,
  types: Readonly<Record<string, Dimensions>> = {},
): IndexCounts {
  const docTypes = new Map<string, DocTypeCounts>();
  for (const [name, dimensions] of Object.entries(types)) {
    docTypes.set(name, {
      ...scope(dimensions),
      assignedBy: { frontmatter: 0, folder: 0, rules: new Map() },
    });
  }
  return { repo: scope(repo), docTypes, untypedDocs: 0 };
}

function synonym(
  id: string,
  variants: string[],
  preferred?: string,
): VariantGroup {
  return {
    id,
    kind: "synonym",
    variants,
    source: "team",
    ...(preferred === undefined ? {} : { preferred }),
  };
}

const PROJECT = synonym("project", ["workspace", "project"], "project");
const BASE = "term.project";
const WITH: readonly [number, Values] = [
  20,
  { project: [85, 17], workspace: [15, 3] },
];
const AGAINST: readonly [number, Values] = [
  20,
  { workspace: [85, 17], project: [15, 6] },
];
const SPLIT: readonly [number, Values] = [
  20,
  { workspace: [50, 10], project: [50, 10] },
];
const FEW: readonly [number, Values] = [4, { workspace: [4, 4] }];

function settled(
  indexCounts: IndexCounts,
  group: VariantGroup = PROJECT,
): boolean | undefined {
  return buildTeamTerms(indexCounts, [group], SETTINGS)[0]?.settled;
}

describe("buildTeamTerms", () => {
  it("counts the docs that use the term, and is not settled at 85% old term", () => {
    expect(
      buildTeamTerms(counts({ [BASE]: AGAINST }), [PROJECT], SETTINGS),
    ).toEqual([
      {
        groupId: "project",
        term: "project",
        places: [{ dimension: BASE, termDocs: 6, docs: 20 }],
        settled: false,
      },
    ]);
  });

  it("is settled when the docs follow the choice", () => {
    expect(settled(counts({ [BASE]: WITH }))).toBe(true);
    expect(settled(counts({ [BASE]: WITH }, { guide: { [BASE]: WITH } }))).toBe(
      true,
    );
  });

  it.each([
    ["a split", SPLIT],
    ["too few docs", FEW],
  ])("is not settled when the whole repo has %s", (_name, repo) => {
    expect(settled(counts({ [BASE]: repo }))).toBe(false);
  });

  it.each([
    ["a convention for the old term", AGAINST],
    ["a split", SPLIT],
  ])("is not settled when one doc type has %s", (_name, type) => {
    const indexCounts = counts(
      { [BASE]: WITH },
      { guide: { [BASE]: WITH }, note: { [BASE]: type } },
    );
    expect(settled(indexCounts)).toBe(false);
  });

  it("is not blocked by a doc type with too few docs or no counts", () => {
    const indexCounts = counts(
      { [BASE]: WITH },
      { guide: { [BASE]: FEW }, note: {} },
    );
    expect(settled(indexCounts)).toBe(true);
  });

  it("is not blocked by a split in fewer docs than needed", () => {
    const split: readonly [number, Values] = [
      4,
      { workspace: [2, 2], project: [2, 2] },
    ];
    expect(
      settled(counts({ [BASE]: WITH }, { guide: { [BASE]: split } })),
    ).toBe(true);
  });

  it("is not settled with no counts at all, even with no docs needed", () => {
    expect(
      buildTeamTerms(counts({}), [PROJECT], { threshold: 0.8, minDocs: 0 }),
    ).toEqual([
      {
        groupId: "project",
        term: "project",
        places: [{ dimension: BASE, termDocs: 0, docs: 0 }],
        settled: false,
      },
    ]);
  });

  const PLACES = synonym("drop-down", ["drop-down", "drop down", "menu"]);
  const BOTH: VariantGroup = { ...PLACES, preferred: "menu" } as VariantGroup;
  const BEFORE = "term.drop-down.before-noun";
  const ELSE = "term.drop-down.elsewhere";
  const MENU: readonly [number, Values] = [20, { menu: [90, 18] }];
  const OTHER: readonly [number, Values] = [20, { "drop down": [90, 18] }];
  const SPARSE: readonly [number, Values] = [2, { menu: [2, 2] }];

  it.each([
    ["both reach it", MENU, MENU, true],
    ["one reaches it, one has too few docs", MENU, SPARSE, true],
    ["the other one reaches it", SPARSE, MENU, true],
    ["one reaches it, one goes against", MENU, OTHER, false],
    ["both have too few docs", SPARSE, SPARSE, false],
  ])("with two places, when %s", (_name, before, elsewhere, expected) => {
    const indexCounts = counts({ [BEFORE]: before, [ELSE]: elsewhere });
    expect(settled(indexCounts, BOTH)).toBe(expected);
  });

  it("looks at both places of a doc type", () => {
    for (const place of [BEFORE, ELSE]) {
      const indexCounts = counts(
        { [BEFORE]: MENU, [ELSE]: MENU },
        { guide: { [place]: OTHER } },
      );
      expect(settled(indexCounts, BOTH)).toBe(false);
    }
  });

  it("looks only before a noun for a hyphenated choice", () => {
    const group = synonym("drop-down", ["drop-down", "drop down"], "drop-down");
    const dash: readonly [number, Values] = [20, { "drop-down": [90, 18] }];
    const indexCounts = counts(
      { [BEFORE]: dash, [ELSE]: OTHER },
      { guide: { [ELSE]: OTHER } },
    );
    expect(buildTeamTerms(indexCounts, [group], SETTINGS)).toEqual([
      {
        groupId: "drop-down",
        term: "drop-down",
        places: [{ dimension: BEFORE, termDocs: 18, docs: 20 }],
        settled: true,
      },
    ]);
  });

  it.each([
    [5, 0.8, true],
    [6, 0.8, false],
    [5, 0.81, false],
  ])("uses minDocs %d and threshold %d", (minDocs, threshold, expected) => {
    const edge = counts({
      [BASE]: [5, { project: [8, 5], workspace: [2, 1] }],
    });
    const [term] = buildTeamTerms(edge, [PROJECT], { threshold, minDocs });
    expect(term?.settled).toBe(expected);
  });

  it("keeps the order of the groups and leaves out those with no choice", () => {
    const groups: VariantGroup[] = [
      synonym("z", ["z1", "z2"], "z1"),
      synonym("plain", ["p1", "p2"]),
      {
        id: "login",
        kind: "verb-noun",
        noun: "login",
        verb: "log in",
        source: "seed",
      },
      synonym("constructor", ["c1", "c2"], "c2"),
    ];
    expect(
      buildTeamTerms(counts({}), groups, SETTINGS).map((term) => term.groupId),
    ).toEqual(["z", "constructor"]);
  });
});
