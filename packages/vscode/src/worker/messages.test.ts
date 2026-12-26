import { expectLinearTime } from "@tulis/testkit";
import { describe, expect, it } from "vitest";
import { makeFlag } from "../test-support/flags.js";
import {
  MAX_SHOWN_LENGTH,
  parseReply,
  parseRequest,
  parseSetup,
  type EvidenceSubject,
} from "./messages.js";
import { MAX_COUNTED_CHECKS } from "./count-messages.js";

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
  const indexed = {
    kind: "indexed",
    docs: 2,
    conventions: 0,
    ms: 1.5,
    tooFewDocs: { found: 2, needed: 5 },
    shallow: true,
  };
  const failed = { kind: "failed", problem: "other", errorName: "TypeError" };
  const reply = (outcome: unknown): object => ({
    kind: "index-reply",
    id: 1,
    outcome,
  });

  it("accepts both outcomes, at the limits too", () => {
    for (const outcome of [
      indexed,
      {
        kind: "indexed",
        docs: 0,
        conventions: 0,
        ms: 0,
        tooFewDocs: undefined,
        shallow: false,
      },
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
      "folder-gone",
      "no-git",
      "no-prod-branch",
      "no-branches",
      "team-file",
      "other",
    ]) {
      const outcome = { kind: "failed", problem, errorName: undefined };
      expect(parseReply(reply(outcome))).toStrictEqual(reply(outcome));
    }
  });

  it("refuses bad counts of too few docs, and a bad shallow", () => {
    for (const tooFewDocs of [
      null,
      {},
      { found: 1 },
      { needed: 1 },
      { found: "1", needed: 5 },
      { found: 1, needed: "5" },
      { found: -1, needed: 5 },
      { found: 5, needed: 5 },
      { found: 6, needed: 5 },
    ]) {
      expect(parseReply(reply({ ...indexed, tooFewDocs }))).toBeUndefined();
    }
    for (const shallow of [undefined, "true", 1]) {
      expect(parseReply(reply({ ...indexed, shallow }))).toBeUndefined();
    }
    for (const key of ["tooFewDocs", "shallow"]) {
      expect(parseReply(reply(without(indexed, key)))).toBeUndefined();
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
    for (const conventions of BAD_COUNTS) {
      const outcome = { ...indexed, conventions };
      expect(parseReply(reply(outcome))).toBeUndefined();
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
    whole: false,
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
    const uncounted = { ...good, count: false, whole: false };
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
  const checked = {
    kind: "checked",
    lines: "changed",
    flags: [flag],
    notes: ["a note"],
  };
  const tooLarge = { kind: "too-large", size: 2, limit: 1 };
  const badMdx = { kind: "invalid-mdx", line: 1 };
  const failed = { kind: "failed", problem: "other", errorName: "TypeError" };
  const REASONS = [
    { kind: "not-markdown" },
    { kind: "not-in-docs-set", settings: undefined },
    { kind: "not-in-docs-set", settings: "/repo/.tulis/config.yaml" },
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

  it("refuses missing, wrong, long or too many notes", () => {
    refused(without(checked, "notes"));
    const long = "x".repeat(MAX_SHOWN_LENGTH + 1);
    const many = Array.from({ length: 21 }, () => "a");
    for (const notes of [undefined, "a", [1], [long], many]) {
      refused({ ...checked, notes });
    }
    accepted({ ...checked, notes: many.slice(0, 20) });
  });

  it("refuses a settings file that is not the config file", () => {
    for (const settings of [
      1,
      "",
      ".tulis/config.yaml",
      "/repo/.tulis/variants.yaml",
      "/repo/config.yaml",
      "/etc/passwd",
    ]) {
      refused(notChecked({ kind: "not-in-docs-set", settings }));
    }
  });

  it("accepts a checked page, with and without flags", () => {
    accepted(checked);
    accepted({ kind: "checked", lines: "all", flags: [], notes: [] });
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
    refused({
      kind: "indexed",
      docs: 1,
      conventions: 0,
      ms: 1,
      tooFewDocs: undefined,
      shallow: false,
    });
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
                order: 2,
                check: "term.login.verb",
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
    order: 2,
    check: "term.login.verb",
  };
  const { details } = makeFlag();
  const flag = { ...makeFlag(), fix };
  const reply = (value: unknown): object => ({
    kind: "check-reply",
    id: 1,
    outcome: { kind: "checked", lines: "all", flags: [value], notes: [] },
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

  it("accepts each order, and a fix with no check", () => {
    for (const order of [1, 2, 3]) accepted(withFix({ ...fix, order }));
    accepted(withFix({ ...fix, check: undefined }));
  });

  it.each([undefined, null, 0, 4, 1.5, "1", true])(
    "refuses the order %s",
    (order) => {
      refused(withFix({ ...fix, order }));
    },
  );

  it.each([null, 1, "", "login", "term.Not an ID", {}])(
    "refuses the check %s",
    (check) => {
      refused(withFix({ ...fix, check }));
    },
  );

  it("refuses a fix that leaves out its order or its check", () => {
    refused(withFix({ ...fix, order: undefined }));
    const { kind, title, edits, order, check } = fix;
    refused(withFix({ kind, title, edits, check }));
    refused(withFix({ kind, title, edits, order }));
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

const SHA1 = "0123456789abcdef".repeat(3).slice(0, 40);
const SHA256 = "0123456789abcdef".repeat(4);
const BAD_BLOBS = [
  "",
  SHA1.slice(1),
  `${SHA1}a`,
  SHA256.slice(1),
  `${SHA256}a`,
  SHA1.toUpperCase(),
  `${SHA1.slice(1)}g`,
  `${SHA1}\n`,
  "HEAD",
  1,
  undefined,
];
const PART = "p".repeat(1_000);
const BAD_PARTS = ["", `${PART}p`, 1, null, ["a"]];
const VALUE_SUBJECT: EvidenceSubject = {
  kind: "value",
  dimension: "term.a",
  value: "b",
  docType: undefined,
};
const TEMPLATE_SUBJECT: EvidenceSubject = { kind: "template", hash: "abc" };
const LONGEST_SUBJECT: EvidenceSubject = {
  kind: "value",
  dimension: PART,
  value: PART,
  docType: PART,
};

/** Every way a subject can be wrong. */
const BAD_SUBJECTS: readonly unknown[] = [
  ...NOT_OBJECTS,
  {},
  { kind: "other", hash: "a" },
  without(TEMPLATE_SUBJECT, "kind"),
  without(TEMPLATE_SUBJECT, "hash"),
  ...[...BAD_PARTS, undefined].map((hash) => ({ kind: "template", hash })),
  ...["kind", "dimension", "value", "docType"].map((key) =>
    without(VALUE_SUBJECT, key),
  ),
  ...[...BAD_PARTS, undefined].flatMap((part) => [
    { ...VALUE_SUBJECT, dimension: part },
    { ...VALUE_SUBJECT, value: part },
  ]),
  ...BAD_PARTS.map((docType) => ({ ...VALUE_SUBJECT, docType })),
];

describe("parseRequest about evidence", () => {
  const evidence = {
    kind: "evidence",
    id: 1,
    folder: "/docs",
    file: "/docs/a.md",
    subject: VALUE_SUBJECT,
  };
  const example = {
    kind: "example",
    id: 2,
    folder: "/docs",
    file: "guides/a.md",
    blob: SHA1,
  };

  it("accepts both, at the limits too, without extra keys", () => {
    for (const value of [
      evidence,
      { ...evidence, subject: TEMPLATE_SUBJECT },
      { ...evidence, subject: LONGEST_SUBJECT, file: LONGEST },
      { ...evidence, subject: { kind: "template", hash: PART } },
      example,
      { ...example, blob: SHA256, file: LONGEST },
    ]) {
      expect(parseRequest({ ...value, more: 1 })).toStrictEqual(value);
    }
    const padded = { ...evidence, subject: { ...VALUE_SUBJECT, more: 1 } };
    expect(parseRequest(padded)).toStrictEqual(evidence);
  });

  it("refuses a missing field", () => {
    for (const good of [evidence, example]) {
      for (const key of Object.keys(good)) {
        expect(parseRequest(without(good, key))).toBeUndefined();
      }
    }
  });

  it("refuses a wrong field", () => {
    for (const file of BAD_PATHS) {
      expect(parseRequest({ ...evidence, file })).toBeUndefined();
      expect(parseRequest({ ...example, file })).toBeUndefined();
    }
    for (const subject of BAD_SUBJECTS) {
      expect(parseRequest({ ...evidence, subject })).toBeUndefined();
    }
    for (const blob of BAD_BLOBS) {
      expect(parseRequest({ ...example, blob })).toBeUndefined();
    }
  });
});

describe("parseReply for a flag's evidence", () => {
  const count = { text: "t".repeat(1_000), docs: 0 };
  const evidence = { subject: LONGEST_SUBJECT, counts: [count] };
  const reply = (value: unknown): object => ({
    kind: "check-reply",
    id: 1,
    outcome: {
      kind: "checked",
      lines: "all",
      notes: [],
      flags: [{ ...makeFlag(), evidence: value }],
    },
  });

  it("accepts none, no counts, and five counts", () => {
    for (const value of [
      undefined,
      evidence,
      { subject: TEMPLATE_SUBJECT, counts: [] },
      { subject: VALUE_SUBJECT, counts: Array(5).fill(count) },
    ]) {
      expect(parseReply(reply(value))).toStrictEqual(reply(value));
    }
  });

  it("drops extra keys", () => {
    const padded = {
      ...evidence,
      counts: [{ ...count, more: 1 }],
      more: 1,
    };
    expect(parseReply(reply(padded))).toStrictEqual(reply(evidence));
  });

  it("refuses a missing or wrong field", () => {
    for (const value of [
      ...NOT_OBJECTS.filter((bad) => bad !== undefined),
      without(evidence, "subject"),
      without(evidence, "counts"),
      ...BAD_SUBJECTS.map((subject) => ({ ...evidence, subject })),
      ...[undefined, {}, "a", Array(6).fill(count)].map((counts) => ({
        ...evidence,
        counts,
      })),
      ...[
        null,
        without(count, "text"),
        without(count, "docs"),
        { ...count, text: 1 },
        { ...count, text: `${count.text}t` },
        ...BAD_COUNTS.map((docs) => ({ ...count, docs })),
      ].map((bad) => ({ ...evidence, counts: [bad] })),
    ]) {
      expect(parseReply(reply(value))).toBeUndefined();
    }
  });
});

describe("parseReply with examples", () => {
  const shown = "s".repeat(1_000);
  const example = {
    file: "guides/a.md",
    blob: SHA1,
    line: 0,
    name: "a.md",
    folder: "",
    text: "Log in.",
  };
  const failed = { kind: "failed", problem: "other", errorName: "TypeError" };
  const read = { kind: "read", text: "# A", ownCopy: "/docs/a.md" };
  const evidence = (outcome: unknown): object => ({
    kind: "evidence-reply",
    id: 1,
    outcome,
  });
  const exampleReply = (outcome: unknown): object => ({
    kind: "example-reply",
    id: 1,
    outcome,
  });
  const found = (examples: unknown) => ({ kind: "found", examples });

  it("accepts every outcome, at the limits too", () => {
    const longest = {
      file: LONGEST,
      blob: SHA256,
      line: Number.MAX_SAFE_INTEGER,
      name: shown,
      folder: shown,
      text: shown,
    };
    for (const value of [
      evidence(found([])),
      evidence(found(Array(5).fill(longest))),
      evidence(failed),
      exampleReply(read),
      // No limit on the text: the engine caps it.
      exampleReply({ ...read, text: "a".repeat(5_000_000) }),
      exampleReply({ ...read, text: "", ownCopy: undefined }),
      exampleReply({ ...read, ownCopy: LONGEST }),
      exampleReply({ kind: "unavailable" }),
      exampleReply(failed),
    ]) {
      expect(parseReply(value)).toStrictEqual(value);
    }
  });

  it("drops extra keys", () => {
    const padded = evidence({ ...found([{ ...example, more: 1 }]), more: 1 });
    expect(parseReply(padded)).toStrictEqual(evidence(found([example])));
    for (const outcome of [read, { kind: "unavailable" }]) {
      expect(parseReply(exampleReply({ ...outcome, more: 1 }))).toStrictEqual(
        exampleReply(outcome),
      );
    }
  });

  it("refuses a bad example, and the whole answer with it", () => {
    for (const bad of [
      ...NOT_OBJECTS,
      ...Object.keys(example).map((key) => without(example, key)),
      ...BAD_PATHS.map((file) => ({ ...example, file })),
      ...BAD_BLOBS.map((blob) => ({ ...example, blob })),
      ...BAD_COUNTS.map((line) => ({ ...example, line })),
      ...[`${shown}s`, 1, undefined].flatMap((part) => [
        { ...example, name: part },
        { ...example, folder: part },
        { ...example, text: part },
      ]),
    ]) {
      expect(parseReply(evidence(found([example, bad])))).toBeUndefined();
    }
  });

  it("refuses a wrong outcome", () => {
    for (const outcome of [
      ...NOT_OBJECTS,
      {},
      { kind: "found" },
      found(Array(6).fill(example)),
      found("a"),
      { kind: "unavailable" },
      read,
      without(failed, "problem"),
    ]) {
      expect(parseReply(evidence(outcome))).toBeUndefined();
    }
    for (const outcome of [
      ...NOT_OBJECTS,
      {},
      found([]),
      without(read, "text"),
      without(read, "ownCopy"),
      { ...read, text: 1 },
      ...BAD_PATHS.map((ownCopy) => ({ ...read, ownCopy })),
      without(failed, "errorName"),
    ]) {
      expect(parseReply(exampleReply(outcome))).toBeUndefined();
    }
  });
});

describe("messages about team decisions", () => {
  const request = {
    kind: "dismiss",
    id: 1,
    folder: "/docs",
    check: "term.sign-in",
  };
  const reply = {
    kind: "dismiss-reply",
    id: 1,
    outcome: { kind: "team-choice" },
  };

  it("are read as requests and replies", () => {
    expect(parseRequest({ ...request, more: 1 })).toStrictEqual(request);
    expect(parseReply({ ...reply, more: 1 })).toStrictEqual(reply);
  });

  it("are refused when a part is wrong", () => {
    expect(parseRequest({ ...request, check: "term" })).toBeUndefined();
    expect(parseReply({ ...reply, outcome: {} })).toBeUndefined();
    expect(parseReply({ ...reply, id: -1 })).toBeUndefined();
  });
});

describe("parseReply for the check a flag is dismissed under", () => {
  const flag = makeFlag();
  const reply = (value: unknown): object => ({
    kind: "check-reply",
    id: 1,
    outcome: { kind: "checked", lines: "all", flags: [value], notes: [] },
  });

  it("accepts a check ID, or none", () => {
    const longest = `${"a".repeat(63)}.${"b".repeat(64)}`;
    for (const dismiss of ["term.sign-in", longest, undefined]) {
      const value = reply({ ...flag, dismiss });
      expect(parseReply(value)).toStrictEqual(value);
    }
    expect(parseReply(reply(without(flag, "dismiss")))).toStrictEqual(
      reply({ ...flag, dismiss: undefined }),
    );
  });

  it("refuses anything else", () => {
    for (const dismiss of [
      "",
      "term",
      "Term.a",
      "term.a b",
      "a.b.c.d.e",
      `${"a".repeat(64)}.${"b".repeat(64)}`,
      null,
      1,
      ["term.a"],
    ]) {
      expect(parseReply(reply({ ...flag, dismiss }))).toBeUndefined();
    }
  });
});

describe("the messages that count fixes", () => {
  const request = { kind: "count", id: 1, folder: "/docs" };
  const saved = (checks: unknown) => ({
    ...request,
    event: { kind: "saved", checks },
  });

  it("accepts a preview and a save", () => {
    const preview = { ...request, event: { kind: "preview" } };
    expect(parseRequest(preview)).toStrictEqual(preview);
    const many = saved(["term.a", "term.a", "heading.case.h1"]);
    expect(parseRequest(many)).toStrictEqual(many);
    expect(parseRequest(saved([]))).toStrictEqual(saved([]));
  });

  it.each([
    ["no event", request],
    ["an event that is no object", { ...request, event: "preview" }],
    ["another kind", { ...request, event: { kind: "index" } }],
    ["no checks", { ...request, event: { kind: "saved" } }],
    ["checks that are no list", saved("term.a")],
    ["a check that is not one", saved(["term.a", "words from a page"])],
    ["too many", saved(new Array(MAX_COUNTED_CHECKS + 1).fill("term.a"))],
  ])("refuses a request with %s", (_name, value) => {
    expect(parseRequest(value)).toBeUndefined();
  });

  it("accepts the most checks", () => {
    const most = saved(new Array(MAX_COUNTED_CHECKS).fill("term.a"));
    expect(parseRequest(most)).toStrictEqual(most);
  });

  it("reads the reply, which has no outcome", () => {
    const reply = { kind: "count-reply", id: 2 };
    expect(parseReply({ ...reply, more: 1 })).toStrictEqual(reply);
    expect(parseReply({ ...reply, id: -1 })).toBeUndefined();
    expect(parseReply({ kind: "count-reply" })).toBeUndefined();
  });
});

describe("parseReply for how far an indexing has got", () => {
  const progress = { kind: "index-progress", id: 1, done: 2, total: 5 };

  it("reads it, from none done to all", () => {
    for (const done of [0, 2, 5]) {
      const value = { ...progress, done };
      expect(parseReply({ ...value, more: 1 })).toStrictEqual(value);
    }
  });

  it.each(["id", "done", "total"])("refuses a wrong %s", (key) => {
    expect(parseReply(without(progress, key))).toBeUndefined();
    for (const bad of BAD_COUNTS) {
      expect(parseReply({ ...progress, [key]: bad })).toBeUndefined();
    }
  });

  it("refuses more done than there is", () => {
    expect(parseReply({ ...progress, done: 6 })).toBeUndefined();
  });
});

describe("the messages about clearing a cache", () => {
  const request = { kind: "clear", id: 1, folder: "/docs" };
  const reply = (outcome: unknown) => ({ kind: "clear-reply", id: 1, outcome });

  it("accepts the request and both answers", () => {
    expect(parseRequest(request)).toStrictEqual(request);
    for (const outcome of [
      { kind: "cleared", had: true },
      { kind: "cleared", had: false },
      { kind: "failed", problem: "folder-gone", errorName: undefined },
    ]) {
      expect(parseReply(reply(outcome))).toStrictEqual(reply(outcome));
    }
  });

  it.each([
    undefined,
    {},
    { kind: "cleared" },
    { kind: "cleared", had: "true" },
    { kind: "cleared", had: 1 },
    { kind: "saved" },
    { kind: "failed" },
  ])("refuses the answer %j", (outcome) => {
    expect(parseReply(reply(outcome))).toBeUndefined();
  });
});

describe("whether a check is of the whole page", () => {
  const check = {
    kind: "check",
    id: 1,
    folder: "/docs",
    file: "/docs/a.md",
    text: "",
    count: false,
    whole: true,
  };

  it("has to be true or false", () => {
    expect(parseRequest(check)).toStrictEqual(check);
    for (const whole of [undefined, "true", 1, null]) {
      expect(parseRequest({ ...check, whole })).toBeUndefined();
    }
  });
});

describe("the group of a flag's words", () => {
  const reply = (term: unknown) => ({
    kind: "check-reply",
    id: 1,
    outcome: {
      kind: "checked",
      lines: "all",
      flags: [{ ...makeFlag(), term }],
      notes: [],
    },
  });

  it("is an id, or nothing", () => {
    for (const term of [undefined, "a", "log-in-2", "a".repeat(64)]) {
      expect(parseReply(reply(term))).toStrictEqual(reply(term));
    }
    for (const term of ["", "A", "a b", "a--b", "a".repeat(65), 1, null]) {
      expect(parseReply(reply(term))).toBeUndefined();
    }
  });
});
