import { describe, expect, it } from "vitest";
import {
  findAuditProblems,
  findUnpinnedActions,
  findWritePermissions,
  hasTopLevelReadPermissions,
} from "./workflow-rules.js";

const SHA = "3d3c42e5aac5ba805825da76410c181273ba90b1";

describe("findUnpinnedActions", () => {
  it("accepts pinned actions", () => {
    const text = [
      `uses: actions/checkout@${SHA} # v7.0.1`,
      `  - uses: github/codeql-action/init@${SHA}`,
      `uses: "actions/checkout@${SHA}"`,
      `uses: 'actions/checkout@${SHA}' # v7`,
      `- uses: actions/checkout@${SHA}`,
    ].join("\n");
    expect(findUnpinnedActions(text)).toEqual([]);
  });

  const bad: [string, string][] = [
    ["a tag", "uses: actions/checkout@v7"],
    ["a branch", "uses: actions/checkout@main"],
    ["a short SHA", "uses: actions/checkout@3d3c42e"],
    ["uppercase hex", `uses: actions/checkout@${SHA.toUpperCase()}`],
    ["non-hex characters", `uses: actions/checkout@${"g".repeat(40)}`],
    ["a 41 character SHA", `uses: actions/checkout@${SHA}0`],
    ["no @", "uses: actions/checkout"],
    ["a local action", "uses: ./local-action"],
    ["a docker image", "uses: docker://alpine:3"],
    ["a mismatched quote", `uses: "actions/checkout@${SHA}`],
  ];
  for (const [name, line] of bad) {
    it(`flags ${name} with its line number`, () => {
      const text = `a: 1\nsteps:\n  - ${line}\n`;
      expect(findUnpinnedActions(text)).toEqual([
        { line: 3, text: `- ${line}` },
      ]);
    });
  }

  it("ignores comments and mid-text mentions", () => {
    const text = [
      "# uses: foo@v1",
      "  # uses: foo@v1",
      "run: echo uses: foo@v1",
      "name: uses: foo@v1",
    ].join("\n");
    expect(findUnpinnedActions(text)).toEqual([]);
  });

  it("gives the same results for CRLF input", () => {
    const lf = `a: 1\nuses: actions/checkout@v7\nuses: x/y@${SHA}\n`;
    const crlf = lf.replace(/\n/g, "\r\n");
    expect(findUnpinnedActions(crlf)).toEqual(findUnpinnedActions(lf));
    expect(findUnpinnedActions(crlf)).toEqual([
      { line: 2, text: "uses: actions/checkout@v7" },
    ]);
  });
});

describe("findWritePermissions", () => {
  const bad = [
    "contents: write",
    "id-token: write",
    "permissions: write-all",
    'contents: "write"',
    "contents: 'write'",
    "contents: write # needed for release",
    "permissions: { contents: write }",
    "permissions: {contents: read, issues: write}",
  ];
  for (const line of bad) {
    it(`flags ${line}`, () => {
      const text = `permissions:\n  ${line}\n`;
      expect(findWritePermissions(text)).toEqual([{ line: 2, text: line }]);
    });
  }

  it("allows read, none and read-all", () => {
    const text = [
      "contents: read",
      "packages: none",
      "permissions: read-all",
      "permissions: { contents: read } # not write",
      "# contents: write",
    ].join("\n");
    expect(findWritePermissions(text)).toEqual([]);
  });

  it("gives the same results for CRLF input", () => {
    const lf = "permissions:\n  contents: write\n  issues: read\n";
    const crlf = lf.replace(/\n/g, "\r\n");
    expect(findWritePermissions(crlf)).toEqual(findWritePermissions(lf));
    expect(findWritePermissions(crlf)).toEqual([
      { line: 2, text: "contents: write" },
    ]);
  });
});

describe("hasTopLevelReadPermissions", () => {
  it("is true for a top-level permissions block", () => {
    expect(
      hasTopLevelReadPermissions("name: CI\npermissions:\n  contents: read\n"),
    ).toBe(true);
  });

  it("is true for a block with a trailing comment or spaces", () => {
    expect(hasTopLevelReadPermissions("permissions: # read only\n")).toBe(true);
    expect(hasTopLevelReadPermissions("permissions:   \n")).toBe(true);
  });

  it("is true for read-all and an empty map", () => {
    expect(hasTopLevelReadPermissions("permissions: read-all\n")).toBe(true);
    expect(hasTopLevelReadPermissions("permissions: {}\n")).toBe(true);
  });

  it("is false when permissions is only indented under a job", () => {
    const text = "jobs:\n  a:\n    permissions:\n      contents: read\n";
    expect(hasTopLevelReadPermissions(text)).toBe(false);
  });

  it("is false when absent or write-all", () => {
    expect(hasTopLevelReadPermissions("name: CI\n")).toBe(false);
    expect(hasTopLevelReadPermissions("permissions: write-all\n")).toBe(false);
  });

  it("gives the same result for CRLF input", () => {
    expect(
      hasTopLevelReadPermissions("permissions:\r\n  contents: read\r\n"),
    ).toBe(true);
    expect(hasTopLevelReadPermissions("permissions: read-all\r\n")).toBe(true);
  });
});

describe("findAuditProblems", () => {
  const production = [
    "      - name: Audit production dependencies",
    "        run: pnpm audit --prod --audit-level high",
  ].join("\n");
  const development = [
    "      - name: Audit development tools",
    "        run: pnpm audit --audit-level high",
  ].join("\n");
  const workflow = [
    "name: CI",
    "jobs:",
    "  checks:",
    "    name: Lint and audit",
    "    runs-on: ubuntu-latest",
    "    steps:",
    production,
    "",
    "      # A comment between the steps.",
    development,
    "  test:",
    "    name: Test",
    "    if: false",
    "",
  ].join("\n");

  const onlyProduction =
    'step "Audit production dependencies" must hold only: ' +
    "run: pnpm audit --prod --audit-level high";
  const onlyDevelopment =
    'step "Audit development tools" must hold only: ' +
    "run: pnpm audit --audit-level high";
  const command = "run: pnpm audit --audit-level high";

  it("accepts both steps as they are, with LF or CRLF", () => {
    expect(findAuditProblems(workflow)).toEqual([]);
    expect(findAuditProblems(workflow.replace(/\n/g, "\r\n"))).toEqual([]);
  });

  const bad: [string, string, string, string[]][] = [
    [
      "the production step is gone",
      production,
      "",
      ['no step "Audit production dependencies"'],
    ],
    [
      "the development step is gone",
      development,
      "",
      ['no step "Audit development tools"'],
    ],
    [
      "a command ignores failure",
      command,
      `${command} || true`,
      [onlyDevelopment],
    ],
    [
      "a command goes on to a second line",
      command,
      `${command}\n          || true`,
      [onlyDevelopment],
    ],
    [
      "a command checks less",
      "--prod ",
      "--prod --no-optional ",
      [onlyProduction],
    ],
    [
      "a step may fail",
      command,
      `${command}\n        continue-on-error: true`,
      [onlyDevelopment],
    ],
    [
      "a step is conditional",
      command,
      `if: false\n        ${command}`,
      [onlyDevelopment],
    ],
    [
      "the job may fail",
      "    runs-on: ubuntu-latest",
      "    continue-on-error: true",
      ["can let a failed audit pass: continue-on-error: true"],
    ],
    [
      "the job is conditional",
      "    runs-on: ubuntu-latest",
      '    "if": github.ref == 1',
      ['can let a failed audit pass: "if": github.ref == 1'],
    ],
    [
      "the job waits for one that can be skipped",
      "    runs-on: ubuntu-latest",
      "    needs: test",
      ["can let a failed audit pass: needs: test"],
    ],
    [
      "every command gets another shell",
      "jobs:",
      "defaults:\n  run:\n    shell: bash {0} || true\njobs:",
      ["can let a failed audit pass: defaults:"],
    ],
    [
      "the steps are in another job",
      "    name: Lint and audit",
      "    name: Lint",
      ['no job named "Lint and audit"'],
    ],
  ];
  it.each(bad)("reports when %s", (_why, from, to, problems) => {
    const changed = workflow.replace(from, to);
    expect(changed).not.toBe(workflow);
    expect(findAuditProblems(changed)).toEqual(problems);
    expect(findAuditProblems(changed.replace(/\n/g, "\r\n"))).toEqual(problems);
  });
});
