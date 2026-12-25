import { describe, expect, it } from "vitest";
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
