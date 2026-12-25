import { describe, expect, it } from "vitest";

import {
  MAX_PANEL_FLAGS,
  parseFromPanel,
  parseToPanel,
} from "./panel-messages.js";

const row = { label: "You wrote", text: "login" };
const flag = { name: "Spelling", about: "Strong · line 8", rows: [row] };
const list = {
  kind: "flags",
  list: 1,
  page: "guide.md",
  summary: "1 flag",
  note: "Only the first are listed.",
  flags: [flag],
  current: 0,
};
const longest = "a".repeat(1_000);
const long = `${longest}a`;

const withFlag = (change: object) => ({
  ...list,
  flags: [{ ...flag, ...change }],
});
const withRow = (change: object) => withFlag({ rows: [{ ...row, ...change }] });
const without = (value: object, key: string) =>
  Object.fromEntries(Object.entries(value).filter(([name]) => name !== key));
const BAD_NUMBERS = [-1, 1.5, NaN, Infinity, 2 ** 53, "1", null];

describe("parseToPanel", () => {
  it("returns a fresh copy with only the known fields", () => {
    const extra = {
      ...list,
      more: 1,
      flags: [{ ...flag, more: 1, rows: [{ ...row, more: 1 }] }],
    };
    const parsed = parseToPanel(extra);
    expect(parsed).toStrictEqual(list);
    expect(parseToPanel(list)).not.toBe(list);
    expect(
      parseToPanel({ kind: "message", text: "Hello", more: 1 }),
    ).toStrictEqual({ kind: "message", text: "Hello" });
    expect(
      parseToPanel({ kind: "current", list: 0, current: 5_000, more: 1 }),
    ).toStrictEqual({ kind: "current", list: 0, current: 5_000 });
  });

  it("reads a missing note or current as undefined", () => {
    const bare = without(without(list, "note"), "current");
    expect(parseToPanel(bare)).toStrictEqual({
      ...list,
      note: undefined,
      current: undefined,
    });
    expect(parseToPanel({ kind: "current", list: 2 })).toStrictEqual({
      kind: "current",
      list: 2,
      current: undefined,
    });
  });

  it("accepts everything at its limit", () => {
    const full = {
      ...list,
      page: longest,
      summary: longest,
      note: longest,
      flags: Array.from({ length: MAX_PANEL_FLAGS }, () => ({
        name: longest,
        about: longest,
        rows: [row, row, row, { label: longest, text: longest }],
      })),
      current: MAX_PANEL_FLAGS - 1,
    };
    expect(parseToPanel(full)).toStrictEqual(full);
    expect(parseToPanel({ kind: "message", text: longest })).toBeDefined();
  });

  it.each<[string, unknown]>([
    ["nothing", undefined],
    ["null", null],
    ["a string", "flags"],
    ["a list", [list]],
    ["no kind", without(list, "kind")],
    ["another kind", { ...list, kind: "other" }],
    ["a message with no text", { kind: "message" }],
    ["a message with a number", { kind: "message", text: 1 }],
    ["a long message", { kind: "message", text: long }],
    ["no list number", without(list, "list")],
    ["no page", without(list, "page")],
    ["no summary", without(list, "summary")],
    ["no flags", without(list, "flags")],
    ["a long page", { ...list, page: long }],
    ["a long summary", { ...list, summary: long }],
    ["a long note", { ...list, note: long }],
    ["a null note", { ...list, note: null }],
    ["a number as page", { ...list, page: 3 }],
    ["flags not a list", { ...list, flags: { length: 0 } }],
    [
      "too many flags",
      { ...list, flags: Array(MAX_PANEL_FLAGS + 1).fill(flag) },
    ],
    ["a hole in the flags", { ...list, flags: new Array(1) }],
    ["a null flag", { ...list, flags: [null] }],
    ["a bad flag after a good one", { ...list, flags: [flag, null] }],
    ["no name", { ...list, flags: [without(flag, "name")] }],
    ["no about", { ...list, flags: [without(flag, "about")] }],
    ["no rows key", { ...list, flags: [without(flag, "rows")] }],
    ["a long name", withFlag({ name: long })],
    ["a long about", withFlag({ about: long })],
    ["rows not a list", withFlag({ rows: "row" })],
    ["no rows", withFlag({ rows: [] })],
    ["five rows", withFlag({ rows: [row, row, row, row, row] })],
    ["a null row", withFlag({ rows: [null] })],
    ["a bad row after a good one", withFlag({ rows: [row, null] })],
    ["no label", withFlag({ rows: [without(row, "label")] })],
    ["no text", withFlag({ rows: [without(row, "text")] })],
    ["a long label", withRow({ label: long })],
    ["a long text", withRow({ text: long })],
    ["a number as text", withRow({ text: 1 })],
    ["current past the end", { ...list, current: 1 }],
    ...BAD_NUMBERS.flatMap((bad): [string, unknown][] => [
      [`list ${String(bad)}`, { ...list, list: bad }],
      [`current ${String(bad)}`, { ...list, current: bad }],
      [`moved list ${String(bad)}`, { kind: "current", list: bad }],
      [`moved to ${String(bad)}`, { kind: "current", list: 1, current: bad }],
    ]),
    ["a move with no list", { kind: "current", current: 1 }],
  ])("refuses %s", (_what, value) => {
    expect(parseToPanel(value)).toBeUndefined();
  });
});

describe("parseFromPanel", () => {
  it("returns a fresh copy with only the known fields", () => {
    expect(parseFromPanel({ kind: "ready", more: 1 })).toStrictEqual({
      kind: "ready",
    });
    expect(
      parseFromPanel({ kind: "go", list: 3, index: 0, more: 1 }),
    ).toStrictEqual({ kind: "go", list: 3, index: 0 });
  });

  it.each<[string, unknown]>([
    ["nothing", undefined],
    ["null", null],
    ["a string", "ready"],
    ["no kind", {}],
    ["another kind", { kind: "other", list: 1, index: 1 }],
    ["no list", { kind: "go", index: 1 }],
    ["no index", { kind: "go", list: 1 }],
    ...BAD_NUMBERS.flatMap((bad): [string, unknown][] => [
      [`list ${String(bad)}`, { kind: "go", list: bad, index: 0 }],
      [`index ${String(bad)}`, { kind: "go", list: 0, index: bad }],
    ]),
  ])("refuses %s", (_what, value) => {
    expect(parseFromPanel(value)).toBeUndefined();
  });
});
