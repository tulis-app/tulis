import { isValidBranchName } from "@tulis/pena";
import { describe, expect, it } from "vitest";
import { isBranch, parseFailed } from "./message-parts.js";

const BIDI = String.fromCodePoint(0x202e);
const C1 = String.fromCodePoint(0x85);
const NUL = String.fromCodePoint(0);
const DELETE = String.fromCodePoint(0x7f);

const NAMES = [
  "main",
  "release/1.0",
  "a".repeat(255),
  "a".repeat(256),
  "",
  "-x",
  "--output=x",
  "@",
  "HEAD",
  "a b",
  "a~1",
  "a^",
  "a:b",
  "a?",
  "a*",
  "a[b",
  "a\\b",
  "a..b",
  "a@{1}",
  "/a",
  "a/",
  "a.lock",
  ".a",
  "a.",
  "[x](command:y)",
  `a${BIDI}`,
  `a${C1}`,
  `a${NUL}`,
  `a${DELETE}`,
  "a\nb",
];

describe("isBranch", () => {
  it("accepts whatever the engine accepts", () => {
    const accepted = NAMES.filter(isValidBranchName);
    expect(accepted).toContain("main");
    expect(accepted.filter((name) => !isBranch(name))).toEqual([]);
  });

  it.each([
    "",
    "a".repeat(256),
    "a b",
    "a~",
    "a^",
    "a:",
    "a?",
    "a*",
    "a[",
    "a\\",
    "a\n",
    `a${NUL}`,
    `a${DELETE}`,
    "[x](command:y)",
    7,
    undefined,
  ])("refuses %j", (name) => {
    expect(isBranch(name)).toBe(false);
  });
});

describe("parseFailed with facts", () => {
  const failed = (problem: string, facts: object = {}): object => ({
    kind: "failed",
    problem,
    errorName: undefined,
    ...facts,
  });
  const config = ".tulis/config.yaml";
  const path = "/repo/.tulis/config.yaml";

  it.each([
    failed("folder-gone"),
    failed("no-branches"),
    failed("no-prod-branch"),
    failed("no-prod-branch", { branch: "main" }),
    failed("team-file"),
    failed("team-file", { file: config }),
    failed("team-file", { file: ".tulis/variants.yaml", line: 1 }),
    failed("team-file", { file: config, path }),
    failed("team-file", {
      file: config,
      path: "C:\\repo\\.tulis\\config.yaml",
    }),
  ])("accepts %j", (value) => {
    expect(parseFailed(value)).toStrictEqual(value);
  });

  it.each([
    failed("no-prod-branch", { branch: 1 }),
    failed("no-prod-branch", { branch: "a b" }),
    failed("no-branches", { branch: "main" }),
    failed("team-file", { branch: "main" }),
    failed("team-file", { file: 1 }),
    failed("team-file", { file: "docs/a.md" }),
    failed("other", { file: config }),
    failed("team-file", { line: 1 }),
    failed("team-file", { file: config, line: 0 }),
    failed("team-file", { file: config, line: 1.5 }),
    failed("team-file", { file: config, line: "1" }),
    failed("other", { line: 1 }),
    failed("team-file", { path }),
    failed("team-file", { file: config, path: 1 }),
    failed("team-file", { file: config, path: ".tulis/config.yaml" }),
    failed("team-file", { file: config, path: "/repo/config.yaml" }),
    failed("team-file", { file: config, path: "/repo/.tulis/other.yaml" }),
    failed("team-file", { file: config, path: "/repo/.tulis/variants.yaml" }),
    failed("team-file", { file: config, path: "/etc/passwd" }),
    failed("other", { path }),
  ])("refuses %j", (value) => {
    expect(parseFailed(value)).toBeUndefined();
  });
});
