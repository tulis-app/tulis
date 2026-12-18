import { describe, expect, it } from "vitest";
import { DEFAULT_CONFIG } from "../config/config-defaults.js";
import type { TulisConfig } from "../config/config-types.js";
import { indexSettingsHash } from "./index-settings.js";

const BASE: TulisConfig = {
  ...DEFAULT_CONFIG,
  include: ["docs/**/*.md"],
  exclude: ["docs/drafts/**"],
  docTypes: {
    frontmatterKey: "type",
    rules: [{ type: "guide", include: ["docs/guides/**"] }],
  },
};

function hash(
  change: Partial<TulisConfig> = {},
  products: readonly string[] | undefined = ["Acme"],
): string {
  return indexSettingsHash({ ...BASE, ...change }, products);
}

describe("indexSettingsHash", () => {
  it("gives 64 lower-case hex characters, the same for equal settings", () => {
    expect(hash()).toMatch(/^[0-9a-f]{64}$/);
    expect(hash()).toBe(hash());
    expect(indexSettingsHash(structuredClone(BASE), ["Acme"])).toBe(hash());
  });

  it("changes with include", () => {
    expect(hash({ include: ["docs/**/*.mdx"] })).not.toBe(hash());
  });

  it("changes with exclude", () => {
    expect(hash({ exclude: [] })).not.toBe(hash());
  });

  it("changes with defaultExcludes", () => {
    expect(hash({ defaultExcludes: !BASE.defaultExcludes })).not.toBe(hash());
  });

  it("changes with the front matter key, and null equals undefined", () => {
    const withKey = (key: string | undefined): string =>
      hash({ docTypes: { ...BASE.docTypes, frontmatterKey: key } });
    expect(withKey("kind")).not.toBe(hash());
    expect(withKey(undefined)).not.toBe(hash());
    expect(withKey(undefined)).not.toBe(withKey("null"));
  });

  it("changes with the rules, their type, globs and order", () => {
    const withRules = (rules: TulisConfig["docTypes"]["rules"]): string =>
      hash({ docTypes: { ...BASE.docTypes, rules } });
    expect(withRules([])).not.toBe(hash());
    expect(
      withRules([{ type: "tutorial", include: ["docs/guides/**"] }]),
    ).not.toBe(hash());
    expect(withRules([{ type: "guide", include: ["docs/other/**"] }])).not.toBe(
      hash(),
    );
    const two = [
      { type: "a", include: ["a/**"] },
      { type: "b", include: ["b/**"] },
    ];
    expect(withRules(two)).not.toBe(withRules([...two].reverse()));
  });

  it("changes with maxFileSize", () => {
    expect(hash({ maxFileSize: BASE.maxFileSize + 1 })).not.toBe(hash());
  });

  it("changes with the product names and their order", () => {
    expect(hash({}, ["Acme", "Zed"])).not.toBe(hash());
    expect(hash({}, [])).not.toBe(hash());
    expect(hash({}, ["Acme", "Zed"])).not.toBe(hash({}, ["Zed", "Acme"]));
  });

  it("treats undefined product names as none", () => {
    expect(indexSettingsHash(BASE, undefined)).toBe(
      indexSettingsHash(BASE, []),
    );
  });

  it("ignores threshold, minDocs, the other tuning values and prodBranch", () => {
    expect(hash({ threshold: BASE.threshold + 0.1 })).toBe(hash());
    expect(hash({ minDocs: BASE.minDocs + 5 })).toBe(hash());
    expect(hash({ prodBranch: "release" })).toBe(hash());
    expect(
      hash({
        tuning: {
          ...BASE.tuning,
          historyMaxCommits: 1,
        },
      }),
    ).toBe(hash());
  });

  it("changes with the recency half-life", () => {
    const withHalfLife = (days: number): string =>
      hash({ tuning: { ...BASE.tuning, recencyHalfLifeDays: days } });
    expect(withHalfLife(365)).not.toBe(hash());
    expect(withHalfLife(365)).not.toBe(withHalfLife(366));
    expect(withHalfLife(BASE.tuning.recencyHalfLifeDays)).toBe(hash());
  });
});
