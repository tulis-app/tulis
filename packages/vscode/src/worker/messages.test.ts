import { expectLinearTime } from "@tulis/testkit";
import { describe, expect, it } from "vitest";
import { makeFlag } from "../test-support/flags.js";
import { parseReply, parseRequest, parseSetup } from "./messages.js";

const LONGEST = "a".repeat(32_768);
const NUL = String.fromCodePoint(0);

function without(value: object, key: string): object {
  return Object.fromEntries(
    Object.entries(value).filter(([name]) => name !== key),
  );
}

const NOT_OBJECTS = [undefined, null, 1, "text", true, []];
const BAD_PATHS = ["", `a${NUL}b`, `${LONGEST}a`, 1, null, ["a"]];
const BAD_COUNTS = [
  -1,
  1.5,
  Number.MAX_SAFE_INTEGER + 1,
  Number.NaN,
  Number.POSITIVE_INFINITY,
  "1",
  undefined,
];

describe("parseSetup", () => {
  it("accepts a git path, or none", () => {
    expect(parseSetup({ gitPath: "/usr/bin/git" })).toEqual({
      gitPath: "/usr/bin/git",
    });
    expect(parseSetup({ gitPath: undefined })).toStrictEqual({
      gitPath: undefined,
    });
    expect(parseSetup({ gitPath: LONGEST })).toEqual({ gitPath: LONGEST });
  });

  it("drops extra keys", () => {
    expect(parseSetup({ gitPath: "g", more: 1 })).toStrictEqual({
      gitPath: "g",
    });
  });

  it("refuses anything else", () => {
    for (const value of [...NOT_OBJECTS, {}]) {
      expect(parseSetup(value)).toBeUndefined();
    }
    for (const gitPath of BAD_PATHS) {
      expect(parseSetup({ gitPath })).toBeUndefined();
    }
  });
});

describe("parseRequest", () => {
  const good = { kind: "index", id: 0, folder: "/docs" };

  it("accepts a request, at the limits too", () => {
    expect(parseRequest(good)).toEqual(good);
    const limits = {
      kind: "index",
      id: Number.MAX_SAFE_INTEGER,
      folder: LONGEST,
    };
    expect(parseRequest(limits)).toEqual(limits);
  });

  it("builds a fresh object without extra keys", () => {
    const value = { ...good, more: 1 };
    const parsed = parseRequest(value);
    expect(parsed).toStrictEqual(good);
    expect(parsed).not.toBe(value);
  });

  it("refuses a missing or wrong field", () => {
    for (const value of NOT_OBJECTS) {
      expect(parseRequest(value)).toBeUndefined();
    }
    for (const key of Object.keys(good)) {
      expect(parseRequest(without(good, key))).toBeUndefined();
    }
    expect(parseRequest({ ...good, kind: "check" })).toBeUndefined();
    for (const id of BAD_COUNTS) {
      expect(parseRequest({ ...good, id })).toBeUndefined();
    }
    for (const folder of BAD_PATHS) {
      expect(parseRequest({ ...good, folder })).toBeUndefined();
    }
  });
});

describe("parseReply", () => {
  const indexed = { kind: "indexed", docs: 2, ms: 1.5 };
  const failed = { kind: "failed", problem: "other", errorName: "TypeError" };
  const reply = (outcome: unknown): object => ({
    kind: "index-reply",
    id: 1,
    outcome,
  });

  it("accepts both outcomes, at the limits too", () => {
    for (const outcome of [
      indexed,
      { kind: "indexed", docs: 0, ms: 0 },
      failed,
      { ...failed, errorName: "a".repeat(64) },
      { ...failed, errorName: undefined },
    ]) {
      expect(parseReply(reply(outcome))).toStrictEqual(reply(outcome));
    }
  });

  it("accepts every problem", () => {
    for (const problem of [
      "not-a-repo",
      "no-git",
      "no-prod-branch",
      "team-file",
      "other",
    ]) {
      const outcome = { kind: "failed", problem, errorName: undefined };
      expect(parseReply(reply(outcome))).toStrictEqual(reply(outcome));
    }
  });

  it("drops extra keys at both levels", () => {
    for (const outcome of [indexed, failed]) {
      const value = { ...reply({ ...outcome, more: 1 }), more: 1 };
      expect(parseReply(value)).toStrictEqual(reply(outcome));
    }
  });

  it("refuses a missing or wrong field of the reply", () => {
    for (const value of NOT_OBJECTS) {
      expect(parseReply(value)).toBeUndefined();
      expect(parseReply(reply(value))).toBeUndefined();
    }
    for (const key of Object.keys(reply(indexed))) {
      expect(parseReply(without(reply(indexed), key))).toBeUndefined();
    }
    expect(parseReply({ ...reply(indexed), kind: "index" })).toBeUndefined();
    for (const id of BAD_COUNTS) {
      expect(parseReply({ ...reply(indexed), id })).toBeUndefined();
    }
  });

  it("refuses a missing or wrong field of an outcome", () => {
    for (const outcome of [indexed, failed]) {
      for (const key of Object.keys(outcome)) {
        expect(parseReply(reply(without(outcome, key)))).toBeUndefined();
      }
    }
    expect(parseReply(reply({ ...indexed, kind: "done" }))).toBeUndefined();
    for (const docs of BAD_COUNTS) {
      expect(parseReply(reply({ ...indexed, docs }))).toBeUndefined();
    }
    for (const ms of [-0.1, Number.NaN, Number.POSITIVE_INFINITY, "1"]) {
      expect(parseReply(reply({ ...indexed, ms }))).toBeUndefined();
    }
    // Without a name, so only the check on the problem can refuse it.
    const unknown = { ...failed, problem: "new", errorName: undefined };
    expect(parseReply(reply(unknown))).toBeUndefined();
  });

  it("refuses an error name that could carry text", () => {
    for (const errorName of [
      "",
      "a".repeat(65),
      "Type Error",
      "Error: secret",
      "Error\n",
      1,
    ]) {
      expect(parseReply(reply({ ...failed, errorName }))).toBeUndefined();
    }
    const teamFile = { ...failed, problem: "team-file" };
    expect(parseReply(reply(teamFile))).toBeUndefined();
  });
});

describe("parseRequest for a check", () => {
  const good = {
    kind: "check",
    id: 0,
    folder: "/docs",
    file: "/docs/page.md",
    text: "# Title\n",
    count: true,
  };

  it("accepts a request, at the limits too", () => {
    expect(parseRequest(good)).toStrictEqual(good);
    const limits = {
      ...good,
      id: Number.MAX_SAFE_INTEGER,
      folder: LONGEST,
      file: LONGEST,
    };
    expect(parseRequest(limits)).toStrictEqual(limits);
  });

  it("takes count as true or false, and nothing else", () => {
    const uncounted = { ...good, count: false };
    expect(parseRequest(uncounted)).toStrictEqual(uncounted);
    for (const count of [undefined, null, 0, 1, "false", {}]) {
      expect(parseRequest({ ...good, count })).toBeUndefined();
    }
  });

  it("sets no limit of its own on the text", () => {
    for (const text of ["", `a${NUL}b`, "a".repeat(5_000_000)]) {
      expect(parseRequest({ ...good, text })).toStrictEqual({ ...good, text });
    }
  });

  it("builds a fresh object without extra keys", () => {
    const value = { ...good, more: 1 };
    const parsed = parseRequest(value);
    expect(parsed).toStrictEqual(good);
    expect(parsed).not.toBe(value);
  });

  it("refuses a missing or wrong field", () => {
    for (const key of Object.keys(good)) {
      expect(parseRequest(without(good, key))).toBeUndefined();
    }
    expect(parseRequest({ ...good, kind: "checks" })).toBeUndefined();
    for (const id of BAD_COUNTS) {
      expect(parseRequest({ ...good, id })).toBeUndefined();
    }
    for (const path of BAD_PATHS) {
      expect(parseRequest({ ...good, folder: path })).toBeUndefined();
      expect(parseRequest({ ...good, file: path })).toBeUndefined();
    }
    for (const text of [undefined, null, 1, true, ["a"], {}]) {
      expect(parseRequest({ ...good, text })).toBeUndefined();
    }
  });
});

describe("parseReply for a check", () => {
  const place = (line: number, character: number) => ({ line, character });
  const flag = makeFlag({ end: place(0, 1) });
  const checked = { kind: "checked", lines: "changed", flags: [flag] };
  const tooLarge = { kind: "too-large", size: 2, limit: 1 };
  const badMdx = { kind: "invalid-mdx", line: 1 };
  const failed = { kind: "failed", problem: "other", errorName: "TypeError" };
  const REASONS = [
    { kind: "not-markdown" },
    { kind: "not-in-docs-set" },
    tooLarge,
    { kind: "non-english" },
    badMdx,
    { kind: "too-deep" },
    { kind: "unreadable" },
    { kind: "time-limit" },
    { kind: "missing" },
    { kind: "link" },
    { kind: "outside-repo" },
    { kind: "bad-name" },
  ];
  const reply = (outcome: unknown): object => ({
    kind: "check-reply",
    id: 1,
    outcome,
  });
  const notChecked = (reason: unknown) => ({ kind: "not-checked", reason });
  const withFlags = (flags: unknown) => ({ ...checked, flags });
  const refused = (outcome: unknown) => {
    expect(parseReply(reply(outcome))).toBeUndefined();
  };
  const accepted = (outcome: unknown) => {
    expect(parseReply(reply(outcome))).toStrictEqual(reply(outcome));
  };

  it("accepts a checked page, with and without flags", () => {
    accepted(checked);
    accepted({ kind: "checked", lines: "all", flags: [] });
    const hint = makeFlag({
      level: "hint",
      start: place(0, 9),
      end: place(1, 0),
    });
    accepted(withFlags([flag, hint]));
    const far = Number.MAX_SAFE_INTEGER;
    accepted(
      withFlags([{ ...flag, start: place(far, 0), end: place(far, far) }]),
    );
  });

  it.each(REASONS)("accepts the reason $kind", (reason) => {
    accepted(notChecked(reason));
  });

  it.each(REASONS)("drops extra keys for the reason $kind", (reason) => {
    const outcome = { ...notChecked({ ...reason, more: 1 }), more: 1 };
    expect(parseReply({ ...reply(outcome), more: 1 })).toStrictEqual(
      reply(notChecked(reason)),
    );
  });

  it.each(REASONS)("refuses a missing field of $kind", (reason) => {
    for (const key of Object.keys(reason)) {
      refused(notChecked(without(reason, key)));
    }
  });

  it("refuses an unknown reason, or one that is not an object", () => {
    refused(notChecked({ kind: "other" }));
    for (const reason of NOT_OBJECTS) {
      refused(notChecked(reason));
    }
    refused({ kind: "not-checked" });
  });

  it("refuses a wrong size or limit", () => {
    for (const bad of BAD_COUNTS) {
      refused(notChecked({ ...tooLarge, size: bad }));
      refused(notChecked({ ...tooLarge, limit: bad }));
    }
  });

  it("takes a line of 1 or more, or none, for broken MDX", () => {
    accepted(notChecked({ ...badMdx, line: undefined }));
    for (const line of [0, -1, 1.5, "1", null, Number.NaN]) {
      refused(notChecked({ ...badMdx, line }));
    }
  });

  it("drops extra keys in a checked page, its flags and places", () => {
    const value = withFlags([
      {
        ...flag,
        start: { ...flag.start, more: 1 },
        end: { ...flag.end, more: 1 },
        more: 1,
      },
    ]);
    expect(parseReply(reply({ ...value, more: 1 }))).toStrictEqual(
      reply(checked),
    );
  });

  it("refuses a missing or wrong field of a checked page", () => {
    for (const key of Object.keys(checked)) {
      refused(without(checked, key));
    }
    refused({ ...checked, kind: "done" });
    refused({ ...checked, lines: "some" });
    for (const flags of [undefined, null, 1, "", "text", {}]) {
      refused(withFlags(flags));
    }
  });

  it.each([
    ["not an object", 1],
    ["null", null],
    ["without a level", without(flag, "level")],
    ["without a start", without(flag, "start")],
    ["without an end", without(flag, "end")],
    ["with an unknown level", { ...flag, level: "weak" }],
    ["with a start that is no place", { ...flag, start: 0 }],
    ["with an end that is no place", { ...flag, end: null }],
    ["that is empty", { ...flag, end: flag.start }],
    [
      "that ends before it starts on its line",
      { ...flag, start: place(2, 5), end: place(2, 4) },
    ],
    [
      "that ends on an earlier line",
      { ...flag, start: place(2, 0), end: place(1, 9) },
    ],
  ])("refuses a flag %s", (_name, bad) => {
    refused(withFlags([flag, bad, flag]));
  });

  it.each(["start", "end"] as const)("refuses a wrong %s place", (side) => {
    const good = { line: 3, character: 3 };
    const ends = makeFlag({
      level: "hint",
      start: place(1, 0),
      end: place(5, 0),
    });
    accepted(withFlags([{ ...ends, [side]: good }]));
    for (const key of ["line", "character"]) {
      refused(withFlags([{ ...ends, [side]: without(good, key) }]));
      for (const bad of BAD_COUNTS) {
        refused(withFlags([{ ...ends, [side]: { ...good, [key]: bad } }]));
      }
    }
  });

  it("refuses a list with a gap", () => {
    const flags: unknown[] = [flag];
    flags[2] = flag;
    refused(withFlags(flags));
  });

  it("checks a failure the same way as for indexing", () => {
    accepted(failed);
    accepted({ ...failed, errorName: undefined });
    expect(parseReply(reply({ ...failed, more: 1 }))).toStrictEqual(
      reply(failed),
    );
    for (const key of Object.keys(failed)) {
      refused(without(failed, key));
    }
    refused({ ...failed, problem: "new", errorName: undefined });
    refused({ ...failed, errorName: "Error: secret" });
  });

  it("refuses a wrong field of the reply", () => {
    for (const key of Object.keys(reply(checked))) {
      expect(parseReply(without(reply(checked), key))).toBeUndefined();
    }
    for (const id of BAD_COUNTS) {
      expect(parseReply({ ...reply(checked), id })).toBeUndefined();
    }
    for (const outcome of NOT_OBJECTS) {
      refused(outcome);
    }
  });

  it("refuses the outcome of the other kind of request", () => {
    refused({ kind: "indexed", docs: 1, ms: 1 });
    for (const outcome of [checked, notChecked({ kind: "link" })]) {
      const value = { ...reply(outcome), kind: "index-reply" };
      expect(parseReply(value)).toBeUndefined();
    }
  });

  it("reads 50,000 flags in linear time", { timeout: 30_000 }, () => {
    const manyFlags = (size: number) =>
      reply(
        withFlags(
          Array.from({ length: size }, (_, line) =>
            makeFlag({
              level: "hint",
              start: place(line, 0),
              end: place(line, 1),
              fix: {
                kind: "edits",
                title: 'Tulis: change to "log in"',
                edits: [
                  {
                    start: place(line, 0),
                    end: place(line, 1),
                    before: "a",
                    after: "b",
                  },
                ],
              },
            }),
          ),
        ),
      );
    expectLinearTime({
      prepare: (size) => {
        const message = manyFlags(size);
        return () => parseReply(message);
      },
      probe: { size: 5_000, limitMs: 250 },
      sizes: [10_000, 50_000],
      smallLimitMs: 300,
      largeLimitMs: 1_000,
      slack: 3,
      floorMs: 250,
    });
    expect(parseReply(manyFlags(50_000))).toStrictEqual(manyFlags(50_000));
  });
});

describe("parseReply for a flag's details and fix", () => {
  const place = (line: number, character: number) => ({ line, character });
  const edit = {
    start: place(0, 0),
    end: place(0, 5),
    before: "login",
    after: "log in",
  };
  const fix = {
    kind: "edits",
    title: 'Tulis: change to "log in"',
    edits: [edit],
  };
  const { details } = makeFlag();
  const flag = { ...makeFlag(), fix };
  const reply = (value: unknown): object => ({
    kind: "check-reply",
    id: 1,
    outcome: { kind: "checked", lines: "all", flags: [value] },
  });
  const accepted = (value: unknown) => {
    expect(parseReply(reply(value))).toStrictEqual(reply(value));
  };
  const refused = (value: unknown) => {
    expect(parseReply(reply(value))).toBeUndefined();
  };
  const withDetails = (changed: unknown) => ({ ...flag, details: changed });
  const withFix = (changed: unknown) => ({ ...flag, fix: changed });
  const withEdits = (edits: unknown) => withFix({ ...fix, edits });
  const withEdit = (changed: object) => withEdits([{ ...edit, ...changed }]);

  const WRONG_TEXT = [undefined, null, 1, true, ["a"], {}];

  it("accepts a fix or none, and usedIn left undefined", () => {
    accepted(flag);
    accepted(withFix({ kind: "none" }));
    accepted(withDetails({ ...details, usedIn: undefined }));
    accepted(
      withDetails({
        ...details,
        target: { kind: "suggestion", text: "Log in." },
      }),
    );
  });

  it("drops extra keys at every level", () => {
    const more = { more: 1 };
    const padded = {
      ...flag,
      details: {
        ...details,
        target: { ...details.target, ...more },
        ...more,
      },
      fix: {
        ...fix,
        edits: [{ ...edit, start: { ...edit.start, ...more }, ...more }],
        ...more,
      },
    };
    expect(parseReply(reply(padded))).toStrictEqual(reply(flag));
    expect(parseReply(reply(withFix({ ...fix, kind: "none" })))).toStrictEqual(
      reply(withFix({ kind: "none" })),
    );
  });

  it.each([
    ["the details", flag, ["details", "fix"], (value: object) => value],
    ["a detail", details, Object.keys(details), withDetails],
    [
      "a target",
      details.target,
      Object.keys(details.target),
      (target: object) => withDetails({ ...details, target }),
    ],
    ["a fix", fix, Object.keys(fix), withFix],
    [
      "an edit",
      edit,
      Object.keys(edit),
      (changed: object) => withEdits([changed]),
    ],
  ] as const)("refuses %s with a missing field", (_n, value, keys, wrap) => {
    accepted(wrap(value));
    for (const key of keys) {
      refused(wrap(without(value, key)));
    }
  });

  it("refuses a value that is not an object", () => {
    for (const value of NOT_OBJECTS) {
      refused(withDetails(value));
      refused(withDetails({ ...details, target: value }));
      refused(withFix(value));
      refused(withEdits([value]));
    }
  });

  it.each([
    ["name", (text: unknown) => withDetails({ ...details, name: text })],
    [
      "youWrote",
      (text: unknown) => withDetails({ ...details, youWrote: text }),
    ],
    [
      "target text",
      (text: unknown) =>
        withDetails({ ...details, target: { ...details.target, text } }),
    ],
    ["usedIn", (text: unknown) => withDetails({ ...details, usedIn: text })],
    ["title", (text: unknown) => withFix({ ...fix, title: text })],
  ])("takes %s as text of 1,000 characters at most", (name, wrap) => {
    accepted(wrap("a".repeat(1_000)));
    refused(wrap("a".repeat(1_001)));
    for (const text of WRONG_TEXT) {
      if (name !== "usedIn" || text !== undefined) refused(wrap(text));
    }
  });

  it.each(["before", "after"])(
    "takes %s as text of 20,000 characters at most",
    (key) => {
      accepted(withEdit({ [key]: "a".repeat(20_000) }));
      refused(withEdit({ [key]: "a".repeat(20_001) }));
      for (const text of WRONG_TEXT) {
        refused(withEdit({ [key]: text }));
      }
    },
  );

  it("refuses an unknown kind of target or fix", () => {
    refused(withDetails({ ...details, target: { kind: "other", text: "a" } }));
    refused(withFix({ ...fix, kind: "replace" }));
    // Only the editor can say that a fix is outdated.
    refused(withFix({ kind: "outdated" }));
    refused(withFix({ ...fix, kind: "outdated" }));
  });

  it.each(["start", "end"])("refuses a wrong %s of an edit", (side) => {
    for (const bad of [0, null, {}]) {
      refused(withEdit({ [side]: bad }));
    }
    for (const bad of BAD_COUNTS) {
      refused(withEdit({ [side]: { line: bad, character: 0 } }));
      refused(withEdit({ [side]: { line: 0, character: bad } }));
    }
  });

  it("takes an edit that adds or removes text, but not one that does nothing", () => {
    accepted(withEdit({ end: edit.start, before: "" }));
    accepted(withEdit({ after: "" }));
    refused(withEdit({ after: edit.before }));
    refused(withEdit({ before: "", after: "" }));
  });

  it("refuses an edit that ends before it starts", () => {
    refused(withEdit({ start: place(0, 5), end: place(0, 4) }));
    refused(withEdit({ start: place(2, 0), end: place(1, 9) }));
  });

  it("takes edits that touch, in page order", () => {
    const at = (from: number, to: number, line = 0) => ({
      ...edit,
      start: place(line, from),
      end: place(line, to),
    });
    accepted(withEdits([at(0, 5), at(5, 9), at(0, 1, 1)]));
    refused(withEdits([at(0, 5), at(4, 9)]));
    refused(withEdits([at(5, 9), at(0, 5)]));
    refused(withEdits([at(0, 1, 1), at(0, 5)]));
  });

  it("takes from 1 to 5,000 edits, with no gap", () => {
    const many = (length: number) =>
      Array.from({ length }, (_, line) => ({
        ...edit,
        start: place(line, 0),
        end: place(line, 5),
      }));
    accepted(withEdits(many(5_000)));
    refused(withEdits(many(5_001)));
    refused(withEdits([]));
    const gap = many(1);
    gap[2] = { ...edit, start: place(9, 0), end: place(9, 5) };
    refused(withEdits(gap));
    for (const edits of [undefined, null, 1, "text", {}]) {
      refused(withEdits(edits));
    }
  });
});
