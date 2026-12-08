import { describe, expect, it } from "vitest";
import type { VariantGroup } from "../config/variants-types.js";
import {
  ANALYSIS_VERSION,
  CACHE_FORMAT_VERSION,
  createCacheKey,
  hashVariantGroups,
  isSameCacheKey,
} from "./cache-key.js";

const groups: readonly VariantGroup[] = [
  {
    id: "a",
    kind: "synonym",
    variants: ["log in", "sign in"],
    source: "team",
  },
  { id: "b", kind: "verb-noun", noun: "login", verb: "log in", source: "seed" },
];

describe("hashVariantGroups", () => {
  it("is 64 lower-case hex characters", () => {
    expect(hashVariantGroups(groups)).toMatch(/^[0-9a-f]{64}$/);
    expect(hashVariantGroups([])).toMatch(/^[0-9a-f]{64}$/);
  });

  it("does not depend on the key order", () => {
    const shuffled: VariantGroup[] = [
      {
        source: "team",
        variants: ["log in", "sign in"],
        kind: "synonym",
        id: "a",
      },
      {
        verb: "log in",
        source: "seed",
        noun: "login",
        kind: "verb-noun",
        id: "b",
      },
    ];
    expect(hashVariantGroups(shuffled)).toBe(hashVariantGroups(groups));
  });

  it("changes when a variant changes", () => {
    const changed: VariantGroup[] = [
      { ...groups[0], variants: ["log in", "sign on"] } as VariantGroup,
      ...groups.slice(1),
    ];
    expect(hashVariantGroups(changed)).not.toBe(hashVariantGroups(groups));
  });

  it("changes when the order of the variants changes", () => {
    const changed: VariantGroup[] = [
      { ...groups[0], variants: ["sign in", "log in"] } as VariantGroup,
      ...groups.slice(1),
    ];
    expect(hashVariantGroups(changed)).not.toBe(hashVariantGroups(groups));
  });

  it("changes when a source changes", () => {
    const changed: VariantGroup[] = [
      { ...groups[0], source: "discovered" } as VariantGroup,
      ...groups.slice(1),
    ];
    expect(hashVariantGroups(changed)).not.toBe(hashVariantGroups(groups));
  });

  it("changes when a group is removed", () => {
    expect(hashVariantGroups(groups.slice(0, 1))).not.toBe(
      hashVariantGroups(groups),
    );
  });

  it("changes when the groups are reordered", () => {
    expect(hashVariantGroups([...groups].reverse())).not.toBe(
      hashVariantGroups(groups),
    );
  });

  it("does not confuse a split value with a joined one", () => {
    const one: VariantGroup[] = [
      { id: "a", kind: "synonym", variants: ["x", "y"], source: "team" },
    ];
    const other: VariantGroup[] = [
      { id: "a", kind: "synonym", variants: ["x,y"], source: "team" },
    ];
    expect(hashVariantGroups(one)).not.toBe(hashVariantGroups(other));
  });

  it("throws on a value nested deeper than 4 levels", () => {
    const deep = [[[[[1]]]]] as unknown as readonly VariantGroup[];
    expect(() => hashVariantGroups(deep)).toThrow(Error);
  });
});

describe("createCacheKey", () => {
  it("uses both constants and the hash", () => {
    expect(createCacheKey(groups)).toEqual({
      formatVersion: CACHE_FORMAT_VERSION,
      analysisVersion: ANALYSIS_VERSION,
      variantsHash: hashVariantGroups(groups),
    });
    expect(CACHE_FORMAT_VERSION).toBe(1);
    expect(ANALYSIS_VERSION).toBe(5);
  });
});

describe("isSameCacheKey", () => {
  const key = createCacheKey(groups);

  it("is true for equal keys", () => {
    expect(isSameCacheKey(key, { ...key })).toBe(true);
  });

  it("is false when any part differs", () => {
    expect(isSameCacheKey(key, { ...key, formatVersion: 2 })).toBe(false);
    expect(
      isSameCacheKey(key, { ...key, analysisVersion: ANALYSIS_VERSION + 1 }),
    ).toBe(false);
    expect(isSameCacheKey(key, { ...key, variantsHash: "0".repeat(64) })).toBe(
      false,
    );
  });
});
