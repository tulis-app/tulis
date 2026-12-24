import { describe, expect, it } from "vitest";
import {
  findRiskyCode,
  guardProblems,
  isProductFile,
  type Allowance,
  type Rule,
} from "./find-risky-code.js";

function rulesOf(source: string, fileName = "x.ts"): Rule[] {
  return findRiskyCode(fileName, source).map((use) => use.rule);
}

// For each rule, code that must be reported and code close to it that must not.
const RULES: readonly (readonly [Rule, string, string])[] = [
  [
    "child_process",
    'import { spawn } from "node:child_process";',
    'import type { ChildProcess } from "node:child_process";',
  ],
  ["vm", 'import { Script } from "vm";', 'import { x } from "./vm.js";'],
  [
    "inspector",
    'import { open } from "node:inspector/promises";',
    'import { x } from "inspector-tools";',
  ],
  ["repl", 'import repl from "node:repl";', 'const repl = "node:repl";'],
  [
    "cluster",
    'const c = require("cluster");',
    'const c = require("./cluster.js");',
  ],
  [
    "module",
    'import { createRequire } from "node:module";',
    "export const module = 1;",
  ],
  ["eval", 'eval("1 + 1");', 'parser.eval("1 + 1");'],
  ["Function", 'const f = new Function("return 1");', "let f: Function;"],
  ["computed import", "await import(name);", 'await import("./checks.js");'],
  ["process member", "process.execve(file);", "other.binding(file);"],
  ["shell", "run(file, [], { shell: true });", 'const shell = "bash";'],
  [
    "test code",
    'import { x } from "./test-support/x.js";',
    'import { x } from "./support/x.js";',
  ],
];

describe("findRiskyCode", () => {
  it.each(RULES)("reports %s", (rule, bad) => {
    expect(rulesOf(bad)).toEqual([rule]);
  });

  it.each(RULES)("leaves alone code close to %s", (_rule, _bad, good) => {
    expect(rulesOf(good)).toEqual([]);
  });

  it.each([
    ['import "node:child_process";', "child_process"],
    ['import { type A } from "node:child_process";', "child_process"],
    ['export * from "node:child_process";', "child_process"],
    ['export { spawn } from "child_process";', "child_process"],
    ['import cp = require("child_process");', "child_process"],
    ['await import("node:child_process");', "child_process"],
    ["await import(`node:vm`);", "vm"],
    ['const cp = require("node:child_process");', "child_process"],
    ['process.getBuiltinModule("vm");', "vm"],
    ["require(name);", "computed import"],
    ["await import(`./${name}.js`);", "computed import"],
    ["process.getBuiltinModule(name);", "computed import"],
    ['(0, eval)("x");', "eval"],
    ['globalThis.eval("x");', "eval"],
    ['globalThis["eval"]("x");', "eval"],
    ['Function("return 1")();', "Function"],
    ['new globalThis.Function("return 1");', "Function"],
    ["const make = Function;", "Function"],
    ['run({ "shell": true });', "shell"],
    ['run({ ["shell"]: "/bin/sh" });', "shell"],
    ["run({ shell });", "shell"],
    ["run({ get shell() { return true; } });", "shell"],
    ["options.shell = true;", "shell"],
    ['options["shell"] ??= true;', "shell"],
    ['process["getBuiltinModule"]("vm");', "computed import"],
    ["const { getBuiltinModule: get } = process;", "computed import"],
    ['globalThis.process.getBuiltinModule("vm");', "computed import"],
    ["const load = require;", "computed import"],
    ['module.require("vm");', "computed import"],
    ['process["binding"]("spawn_sync");', "process member"],
    ["globalThis.process.dlopen(m, file);", "process member"],
    ['(globalThis as Any).eval("x");', "eval"],
    ['(globalThis)["eval"]("x");', "eval"],
    ['globalThis.global.eval("x");', "eval"],
    ["globalThis[name](text);", "eval"],
    ["new Worker(text, { eval: true });", "eval"],
    ['new Worker(text, { "eval": true });', "eval"],
    ['await import("data:text/javascript,run()");', "eval"],
    ['run.constructor("return 1")();', "Function"],
    ['new (run["constructor"])("return 1");', "Function"],
    ['import { createTestRepo } from "@tulis/testkit";', "test code"],
    ['export * from "./discover-test-support.js";', "test code"],
    ['import { x } from "./x.test.js";', "test code"],
  ])("reports %s", (source, rule) => {
    expect(rulesOf(source)).toEqual([rule]);
  });

  it.each([
    'import { exec } from "node:child_process";',
    'import { execSync as run } from "child_process";',
    'import x from "child_process";',
    'import { default as x } from "child_process";',
    'import * as cp from "node:child_process";',
  ])("reports the shell that %s can start", (source) => {
    expect(rulesOf(source)).toEqual(["child_process", "shell"]);
  });

  it.each([
    'export type { ChildProcess } from "node:child_process";',
    'let cp: typeof import("node:child_process");',
    'import type vm = require("node:vm");',
    "const limit = run.timeout === options.shell;",
    "interface Options { shell: boolean }",
    "// eval(text) would be wrong here",
    'const help = "new Function";',
    "const kind = value.constructor;",
    "class A { constructor(x: string) { x.trim(); } }",
    "/a/.exec(text);",
    "const { path } = globalThis.process.env;",
  ])("leaves alone %s", (source) => {
    expect(rulesOf(source)).toEqual([]);
  });

  it("reads JavaScript files and counts lines with CRLF", () => {
    expect(findRiskyCode("x.cjs", 'a();\r\nrequire("vm");\r\n')).toEqual([
      { line: 2, column: 1, rule: "vm" },
    ]);
  });
});

describe("isProductFile", () => {
  it.each([
    "packages/pena/src/index.ts",
    "packages/cli/src/commands/check-command.ts",
    "packages/cli/src/support.ts",
    "packages/vscode/src/extension.ts",
  ])("takes %s", (path) => {
    expect(isProductFile(path)).toBe(true);
  });

  it.each([
    "packages/pena/src/git/git-runner.test.ts",
    "packages/pena/src/test-support/temp-folders.ts",
    "packages/cli/src/test-support.ts",
    "packages/cli/src/discover-test-support.ts",
    "packages/testkit/src/index.ts",
    "packages/cli/bin.js",
    "scripts/corpora/fetch-corpus.ts",
    "tests/ci/ci-guard.test.ts",
  ])("leaves out %s", (path) => {
    expect(isProductFile(path)).toBe(false);
  });
});

describe("guardProblems", () => {
  const allowance: Allowance = {
    path: "packages/a/src/run.ts",
    rule: "child_process",
    reason: "a sample",
  };
  const runner = {
    path: allowance.path,
    text: 'import { execFile } from "node:child_process";',
  };

  it("passes what the allow list covers", () => {
    expect(guardProblems([runner], [allowance])).toEqual([]);
  });

  it("allows a file only the rule it is listed for", () => {
    const more = { ...runner, text: `${runner.text}\neval("x");` };
    expect(guardProblems([more], [allowance])).toEqual([
      "packages/a/src/run.ts:2:1 eval",
    ]);
  });

  it("reports the same code in a file that is not listed", () => {
    const other = { ...runner, path: "packages/a/src/other.ts" };
    expect(guardProblems([runner, other], [allowance])).toEqual([
      "packages/a/src/other.ts:1:1 child_process",
    ]);
  });

  it.each([
    ["the file is gone", []],
    ["the file no longer needs it", [{ ...runner, text: "export {};" }]],
  ])("reports an allow list entry when %s", (_why, files) => {
    expect(guardProblems(files, [allowance])).toEqual([
      "unused allow list entry: packages/a/src/run.ts child_process",
    ]);
  });
});
