import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { listCodeFiles } from "../network/list-code-files.js";
import {
  guardProblems,
  isProductFile,
  type Allowance,
} from "./find-risky-code.js";

// Every entry needs a careful review.
const ALLOWED: readonly Allowance[] = [
  {
    path: "packages/pena/src/git/git-runner.ts",
    rule: "child_process",
    reason: "runs git, with fixed commands and no shell",
  },
  {
    path: "packages/pena/src/git/find-git.ts",
    rule: "child_process",
    reason: "asks the git program it found for its version",
  },
  {
    path: "packages/pena/src/prepare/time-limit.ts",
    rule: "vm",
    reason: "stops slow work; the script it runs is fixed text",
  },
];

const repoRoot = fileURLToPath(new URL("../..", import.meta.url));
const files = listCodeFiles(repoRoot)
  .filter(isProductFile)
  .map((path) => ({ path, text: readFileSync(join(repoRoot, path), "utf8") }));

describe("import guard", () => {
  it("scans the product code", () => {
    const paths = files.map((file) => file.path);
    expect(paths).toContain("packages/pena/src/index.ts");
    expect(paths).toContain("packages/cli/src/main.ts");
  });

  it("starts no programs and runs no text as code, outside the allow list", () => {
    expect(guardProblems(files, ALLOWED)).toEqual([]);
  });
});
