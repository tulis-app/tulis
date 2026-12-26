import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  findAuditProblems,
  findOldestGitProblems,
  findSmokeProblems,
  findUnpinnedActions,
  findWindowsSmokeProblems,
  findWritePermissions,
  hasTopLevelReadPermissions,
  type WorkflowFinding,
} from "./workflow-rules.js";

const repoRoot = fileURLToPath(new URL("../..", import.meta.url));
const workflowDir = ".github/workflows";

// Regular files only: symlinks are skipped, never followed.
function listWorkflowFiles(): string[] {
  return readdirSync(join(repoRoot, workflowDir), { withFileTypes: true })
    .filter(
      (entry) =>
        entry.isFile() &&
        (entry.name.endsWith(".yml") || entry.name.endsWith(".yaml")),
    )
    .map((entry) => entry.name)
    .sort();
}

const files = listWorkflowFiles();

function readWorkflow(name: string): string {
  return readFileSync(join(repoRoot, workflowDir, name), "utf8");
}

function collect(
  rule: (text: string) => WorkflowFinding[],
  label: string,
): string[] {
  const problems: string[] = [];
  for (const name of files) {
    for (const finding of rule(readWorkflow(name))) {
      problems.push(
        `${workflowDir}/${name}:${String(finding.line)} ${label}: ${finding.text}`,
      );
    }
  }
  return problems;
}

/** `engines.vscode` of a package.json, or "" when it says nothing. */
function enginesOf(manifest: unknown): string {
  if (typeof manifest !== "object" || manifest === null) return "";
  if (!("engines" in manifest)) return "";
  const { engines } = manifest;
  if (typeof engines !== "object" || engines === null) return "";
  return "vscode" in engines && typeof engines.vscode === "string"
    ? engines.vscode
    : "";
}

describe("CI guard", () => {
  it("finds the workflow files", () => {
    expect(files.length).toBeGreaterThan(0);
    expect(files).toContain("ci.yml");
  });

  it("pins every action to a commit SHA", () => {
    expect(collect(findUnpinnedActions, "unpinned action")).toEqual([]);
  });

  it("grants no write permissions", () => {
    expect(collect(findWritePermissions, "write permission")).toEqual([]);
  });

  it("fails the build when a dependency audit fails", () => {
    expect(findAuditProblems(readWorkflow("ci.yml"))).toEqual([]);
  });

  it("runs the tests on the oldest git that is accepted", () => {
    expect(findOldestGitProblems(readWorkflow("ci.yml"))).toEqual([]);
  });

  it.each([
    ["Linux", findSmokeProblems],
    ["Windows", findWindowsSmokeProblems],
  ])(
    "checks the extension on %s in the pinned VS Code versions",
    (_system, findProblems) => {
      const manifest: unknown = JSON.parse(
        readFileSync(join(repoRoot, "packages/vscode/package.json"), "utf8"),
      );
      expect(findProblems(readWorkflow("ci.yml"), enginesOf(manifest))).toEqual(
        [],
      );
    },
  );

  it("sets read-only permissions at the top level", () => {
    const missing = files
      .filter((name) => !hasTopLevelReadPermissions(readWorkflow(name)))
      .map((name) => `${workflowDir}/${name} has no top-level permissions`);
    expect(missing).toEqual([]);
  });
});
