import { describe, expect, it } from "vitest";
import { spliceYaml, type YamlChange } from "./splice-yaml.js";

const MAX = 10_000;
const splice = (text: string, change: YamlChange) =>
  spliceYaml(text, change, MAX);
const set = (path: (string | number)[], value: string): YamlChange => ({
  kind: "set",
  path,
  value,
});

describe("spliceYaml", () => {
  it.each(["on", "123", "null", "#x", "a: b", "- a", "[x]", " a ", "'"])(
    "writes %j so that it reads back",
    (value) => {
      expect(splice("a: b\n", set(["a"], value))).toBeDefined();
    },
  );

  it("adds a key at the end of a map in a list", () => {
    expect(
      splice("l:\n  - a: 1\n  - a: 2\n", {
        kind: "add",
        path: ["l", 0],
        key: "b",
        value: "x",
      }),
    ).toBe("l:\n  - a: 1\n    b: x\n  - a: 2\n");
  });

  it.each([
    ["l: []\n", "l:\n  - a: b\n    c: d\n"],
    ["l: []", "l:\n  - a: b\n    c: d"],
    ["l:  [ ] # none\nm: 1\n", "l: # none\n  - a: b\n    c: d\nm: 1\n"],
    ["l:\t[]\r\nm:\r\n- 1\r\n", "l:\r\n- a: b\r\n  c: d\r\nm:\r\n- 1\r\n"],
  ])("opens an empty list in brackets: %j", (text, wanted) => {
    const entry: [string, string][] = [
      ["a", "b"],
      ["c", "d"],
    ];
    expect(splice(text, { kind: "append", key: "l", entry })).toBe(wanted);
  });

  it("sets a new list in as far as the file's other list", () => {
    const entry: [string, string][] = [["a", "b"]];
    expect(splice("m:\n    - 1\n", { kind: "append", key: "l", entry })).toBe(
      "m:\n    - 1\nl:\n    - a: b\n",
    );
  });

  it("removes an entry and leaves the comment above it", () => {
    expect(
      splice("l:\n  # above\n  - a: 1 # gone\n  - a: 2\n", {
        kind: "remove",
        path: ["l", 0],
      }),
    ).toBe("l:\n  # above\n  - a: 2\n");
  });

  it.each<[string, string, YamlChange]>([
    ["an anchor", "a: &x b\n", set(["a"], "c")],
    ["an alias", "x: &x b\na: *x\n", set(["a"], "c")],
    ["a tag", "a: !!str b\n", set(["a"], "c")],
    ["a flow parent", "a: {b: c}\n", set(["a", "b"], "d")],
    ["a block scalar", "a: |\n  b\n", set(["a"], "c")],
    ["a value over two lines", "a: b\n  c\n", set(["a"], "d")],
    ["two documents", "a: b\n---\na: c\n", set(["a"], "c")],
    ["a key twice", "a: b\na: c\n", set(["a"], "d")],
    ["a path that is not there", "a: b\n", set(["z"], "c")],
    [
      "a list in brackets",
      "l: [{a: c}]\n",
      { kind: "append", key: "l", entry: [["a", "b"]] },
    ],
    [
      "an empty list with a comment in it",
      "l: [ # none\n]\n",
      { kind: "append", key: "l", entry: [["a", "b"]] },
    ],
    [
      "an empty list with an anchor",
      "l: &x []\n",
      { kind: "append", key: "l", entry: [["a", "b"]] },
    ],
    [
      "a key with a comment above its list",
      "l:\n  # ours\n  - a: 1\n",
      { kind: "remove", path: ["l"] },
    ],
    [
      "a first key with a comment above the next",
      "l:\n  - a: 1\n    # about b\n    b: 2\n",
      { kind: "remove", path: ["l", 0, "a"] },
    ],
    [
      "a change that would do more",
      "a:\n  - &x 1\n  - *x\n",
      { kind: "remove", path: ["a", 0] },
    ],
  ])("gives up on %s", (_name, text, change) => {
    expect(splice(text, change)).toBeUndefined();
  });

  it("gives up when the new text holds something else", () => {
    // The line it would add reads as a comment, so nothing is added.
    expect(
      splice("a: b\n", { kind: "add", path: [], key: "#c", value: "d" }),
    ).toBeUndefined();
  });

  it("gives up on a text over the limit", () => {
    expect(
      spliceYaml("a: b\n", set(["a"], "x".repeat(20)), 10),
    ).toBeUndefined();
  });
});
