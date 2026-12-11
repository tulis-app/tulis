import { describe, expect, it } from "vitest";
import { mergePluralFolderTypes } from "./merge-plural-folder-types.js";
import type { DocType } from "./resolve-doc-type.js";

const fm = (type: string): DocType => ({ from: "frontmatter", type });
const folder = (type: string): DocType => ({ from: "folder", type });
const rule = (type: string, index = 0): DocType => ({
  from: "rule",
  type,
  rule: index,
});

describe("mergePluralFolderTypes", () => {
  it("merges a plural folder type into a frontmatter type", () => {
    expect(
      mergePluralFolderTypes([fm("task"), folder("tasks"), folder("tasks")]),
    ).toEqual([fm("task"), folder("task"), folder("task")]);
  });

  it("does not merge when no doc got the singular from its frontmatter", () => {
    expect(mergePluralFolderTypes([folder("tasks"), folder("tasks")])).toEqual([
      folder("tasks"),
      folder("tasks"),
    ]);
  });

  it("ignores a singular that only a config rule or a folder produced", () => {
    const types = [rule("task"), folder("task"), folder("tasks")];
    expect(mergePluralFolderTypes(types)).toEqual(types);
  });

  it("merges the es form", () => {
    expect(mergePluralFolderTypes([fm("class"), folder("classes")])).toEqual([
      fm("class"),
      folder("class"),
    ]);
  });

  it("merges the ies form after a consonant and y", () => {
    expect(mergePluralFolderTypes([fm("policy"), folder("policies")])).toEqual([
      fm("policy"),
      folder("policy"),
    ]);
  });

  it("uses s, not ies, after a vowel and y", () => {
    expect(mergePluralFolderTypes([fm("day"), folder("days")])).toEqual([
      fm("day"),
      folder("day"),
    ]);
    expect(mergePluralFolderTypes([fm("day"), folder("daies")])).toEqual([
      fm("day"),
      folder("daies"),
    ]);
  });

  it("does not merge ies for a name without y", () => {
    expect(mergePluralFolderTypes([fm("polic"), folder("policies")])).toEqual([
      fm("polic"),
      folder("policies"),
    ]);
  });

  it("is case-sensitive", () => {
    expect(mergePluralFolderTypes([fm("task"), folder("Tasks")])).toEqual([
      fm("task"),
      folder("Tasks"),
    ]);
    expect(mergePluralFolderTypes([fm("Task"), folder("tasks")])).toEqual([
      fm("Task"),
      folder("tasks"),
    ]);
    expect(mergePluralFolderTypes([fm("box"), folder("Boxes")])).toEqual([
      fm("box"),
      folder("Boxes"),
    ]);
    expect(mergePluralFolderTypes([fm("policy"), folder("POLICIES")])).toEqual([
      fm("policy"),
      folder("POLICIES"),
    ]);
    expect(mergePluralFolderTypes([fm("Task"), folder("Tasks")])).toEqual([
      fm("Task"),
      folder("Task"),
    ]);
  });

  it("never changes frontmatter, rule or none types", () => {
    const types = [
      fm("task"),
      fm("tasks"),
      rule("tasks", 2),
      { from: "none" } as DocType,
      folder("tasks"),
    ];
    expect(mergePluralFolderTypes(types)).toEqual([
      fm("task"),
      fm("tasks"),
      rule("tasks", 2),
      { from: "none" },
      folder("task"),
    ]);
  });

  it("does not merge a folder type that is only the same word", () => {
    const types = [fm("task"), folder("task"), folder("taskss")];
    expect(mergePluralFolderTypes(types)).toEqual(types);
  });

  it("picks the first singular in string order when two fit", () => {
    expect(
      mergePluralFolderTypes([fm("bus"), fm("buse"), folder("buses")]),
    ).toEqual([fm("bus"), fm("buse"), folder("bus")]);
  });

  it("does not change its input and returns an empty list for none", () => {
    const input = [fm("task"), folder("tasks")];
    const copy = [...input];
    mergePluralFolderTypes(input);
    expect(input).toEqual(copy);
    expect(mergePluralFolderTypes([])).toEqual([]);
  });
});
