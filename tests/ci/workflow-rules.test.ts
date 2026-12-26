import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  findAuditProblems,
  findOldestGitProblems,
  findSmokeProblems,
  findUnpinnedActions,
  findWindowsSmokeProblems,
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

describe("findOldestGitProblems", () => {
  const hash =
    "c060291a3ffb43d7c99f4aa5c4d37d3751cf6bca683e7344ea407ea504d9a8d0";
  const step = (name: string, ...body: string[]): string =>
    [`      - name: ${name}`, ...body.map((line) => `        ${line}`)].join(
      "\n",
    );

  const checkout = step(
    "Check out the code",
    "uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1",
  );
  const install = step(
    "Install dependencies",
    "run: pnpm install --frozen-lockfile",
  );
  const cache = step(
    "Cache the git 2.25.0 source",
    "uses: actions/cache@55cc8345863c7cc4c66a329aec7e433d2d1c52a9 # v6.1.0",
    "with:",
    "  path: .cache/git-2.25.0.tar.xz",
    `  key: git-source-${hash}`,
  );
  const sourceRun = `run: echo "${hash}  .cache/git-2.25.0.tar.xz" | sha256sum --check --strict`;
  const useRun = 'run: echo "$RUNNER_TEMP/oldest-git/bin" >> "$GITHUB_PATH"';
  const versionRun = 'run: test "$(git --version)" = "git version 2.25.0"';
  const testRun = "run: pnpm exec vitest run packages";

  const source = step("Check the git 2.25.0 source", sourceRun);
  const build = step("Build git 2.25.0", "run: |", "  make install");
  const use = step("Use git 2.25.0 from here on", useRun);
  const version = step("Check that git is 2.25.0", versionRun);
  const tests = step("Run the engine and command tests", testRun);

  const workflow = [
    "name: CI",
    "jobs:",
    "  oldest-git:",
    "    # A comment in the job.",
    "    name: Test (oldest git)",
    "    runs-on: ubuntu-latest",
    "    timeout-minutes: 25",
    "    steps:",
    checkout,
    step("Set up pnpm (version from package.json)", "uses: a/pnpm"),
    step("Set up Node (version from .node-version)", "uses: a/node"),
    install,
    cache,
    step(
      "Download the git 2.25.0 source (does nothing when cached)",
      "run: |",
      "  curl example.com",
    ),
    source,
    build,
    use,
    version,
    "",
    "      # A comment between the steps.",
    tests,
    "  test:",
    "    name: Test",
    "    if: false",
    "    strategy:",
    "      fail-fast: false",
    "",
  ].join("\n");

  const only = (name: string, run: string): string =>
    `step "${name}" must hold only: ${run}`;
  const onlySource = only("Check the git 2.25.0 source", sourceRun);
  const onlyUse = only("Use git 2.25.0 from here on", useRun);
  const onlyVersion = only("Check that git is 2.25.0", versionRun);
  const onlyTests = only("Run the engine and command tests", testRun);
  const wrongSteps = [
    "the steps must be exactly, in this order:",
    "- name: Check out the code",
    "- name: Set up pnpm (version from package.json)",
    "- name: Set up Node (version from .node-version)",
    "- name: Install dependencies",
    "- name: Cache the git 2.25.0 source",
    "- name: Download the git 2.25.0 source (does nothing when cached)",
    "- name: Check the git 2.25.0 source",
    "- name: Build git 2.25.0",
    "- name: Use git 2.25.0 from here on",
    "- name: Check that git is 2.25.0",
    "- name: Run the engine and command tests",
  ].join("\n");
  const jobLine = "    runs-on: ubuntu-latest";
  const fileKey = (line: string): string =>
    `can change or hide the test run: ${line}`;
  const jobKey = (line: string): string =>
    `not allowed in the oldest git job: ${line}`;
  const cached = (line: string): string =>
    `only the downloaded source may be cached: ${line}`;
  const path = "  path: .cache/git-2.25.0.tar.xz";

  it("accepts the job as it is, with LF or CRLF", () => {
    expect(findOldestGitProblems(workflow)).toEqual([]);
    expect(findOldestGitProblems(workflow.replace(/\n/g, "\r\n"))).toEqual([]);
  });

  const bad: [string, string, string, string[]][] = [
    [
      "the job has another name",
      "    name: Test (oldest git)",
      "    name: Test (old git)",
      ['no job named "Test (oldest git)"'],
    ],
    [
      "the job is conditional",
      jobLine,
      `${jobLine}\n    if: false`,
      [jobKey("if: false")],
    ],
    [
      "the job may fail",
      jobLine,
      `${jobLine}\n    "continue-on-error" : true`,
      [jobKey('"continue-on-error" : true')],
    ],
    [
      "the job waits for one that can be skipped",
      jobLine,
      `${jobLine}\n    needs: test`,
      [jobKey("needs: test")],
    ],
    [
      "the job changes the shell",
      jobLine,
      `${jobLine}\n    defaults:\n      run:\n        shell: bash {0} || true`,
      [jobKey("defaults:")],
    ],
    [
      "the job has a matrix",
      jobLine,
      `${jobLine}\n    strategy: { matrix: { os: [] } }`,
      [jobKey("strategy: { matrix: { os: [] } }")],
    ],
    [
      "the job runs in a container",
      jobLine,
      `${jobLine}\n    container: { image: node, name: git }`,
      [jobKey("container: { image: node, name: git }")],
    ],
    [
      "the job sets variables",
      jobLine,
      `${jobLine}\n    env: { PATH: /usr/bin }`,
      [jobKey("env: { PATH: /usr/bin }")],
    ],
    [
      "the job runs on another system",
      jobLine,
      "    runs-on: ubuntu-latest-arm",
      [jobKey("runs-on: ubuntu-latest-arm")],
    ],
    [
      "the file changes the shell",
      "jobs:",
      "defaults:\n  run:\n    shell: bash {0} || true\njobs:",
      [fileKey("defaults:")],
    ],
    [
      "the file sets variables",
      "jobs:",
      "env:\n  PATH: /usr/bin\njobs:",
      [fileKey("env:")],
    ],
    [
      "the file sets variables in quotes, on one line",
      "jobs:",
      "'env' : { PATH: /usr/bin }\njobs:",
      [fileKey("'env' : { PATH: /usr/bin }")],
    ],
    ["the source check is gone", `${source}\n`, "", [wrongSteps]],
    ["the old git is not put first", `${use}\n`, "", [wrongSteps]],
    ["the version check is removed", `${version}\n`, "", [wrongSteps]],
    ["the tests are not run", tests, "", [wrongSteps]],
    ["the checksum is changed", '"c060291a', '"d060291a', [onlySource]],
    [
      "the source check ignores failure",
      "--check --strict",
      "--check --strict || true",
      [onlySource],
    ],
    [
      "another folder is put first",
      "oldest-git/bin",
      "other-git/bin",
      [onlyUse],
    ],
    [
      "the version check ignores failure",
      versionRun,
      `${versionRun} || true`,
      [onlyVersion],
    ],
    [
      "the version check is conditional",
      versionRun,
      `if: false\n        ${versionRun}`,
      [onlyVersion],
    ],
    ["fewer tests are run", testRun, `${testRun}/cli`, [onlyTests]],
    [
      "the test run ignores failure",
      testRun,
      `${testRun} || true`,
      [onlyTests],
    ],
    [
      "the test step may fail",
      testRun,
      `${testRun}\n        continue-on-error: true`,
      [onlyTests],
    ],
    [
      "the version is checked before the old git is put first",
      `${use}\n${version}`,
      `${version}\n${use}`,
      [wrongSteps],
    ],
    [
      "the checksum step comes after the build",
      `${source}\n${build}`,
      `${build}\n${source}`,
      [wrongSteps],
    ],
    ["the build step is gone", `${build}\n`, "", [wrongSteps]],
    [
      "a step has another name",
      "- name: Build git 2.25.0",
      "- name: Build git",
      [wrongSteps],
    ],
    [
      "a step without a name runs a command",
      tests,
      `      - run: echo /usr/bin >> "$GITHUB_PATH"\n${tests}`,
      [wrongSteps],
    ],
    [
      "a step without a name uses an action",
      install,
      `      - uses: a/b@${"0".repeat(40)}\n${install}`,
      [wrongSteps],
    ],
    [
      "a step comes after the tests",
      tests,
      `${tests}\n${step("Tidy up", "run: true")}`,
      [wrongSteps],
    ],
    [
      "the built folder is cached",
      path,
      '  "path" : ~/oldest-git',
      [cached('"path" : ~/oldest-git')],
    ],
    [
      "the built folder is cached too",
      path,
      "  path: |\n            .cache/git-2.25.0.tar.xz\n            ~/oldest-git",
      [cached("path: |")],
    ],
    [
      "the cache is written on one line",
      cache,
      cache.replace(/with:[\s\S]*/, "with: { key: a, path: ~/oldest-git }"),
      [cached("with: { key: a, path: ~/oldest-git }")],
    ],
  ];
  it.each(bad)("reports when %s", (_why, from, to, problems) => {
    // A function keeps `$` in the new text as it is.
    const changed = workflow.replace(from, () => to);
    expect(changed).not.toBe(workflow);
    expect(findOldestGitProblems(changed)).toEqual(problems);
    expect(findOldestGitProblems(changed.replace(/\n/g, "\r\n"))).toEqual(
      problems,
    );
  });

  it("is not fooled by a step written inside another step's text", () => {
    const decoy = [
      "        env:",
      "          TEXT: |",
      ...tests.split("\n").map((line) => `      ${line}`),
    ].join("\n");
    const changed = workflow
      .replace(tests, () =>
        step("Run the engine and command tests", "run: true"),
      )
      .replace(install, () => `${install}\n${decoy}`);
    expect(changed).toContain("run: true");
    expect(changed).toContain(decoy);
    expect(findOldestGitProblems(changed)).toEqual([onlyTests]);
  });
});

describe("findSmokeProblems", () => {
  const real = readFileSync(
    new URL("../../.github/workflows/ci.yml", import.meta.url),
    "utf8",
  ).replace(/\r\n/g, "\n");
  const at = real.indexOf("  smoke:\n");
  const end = real.indexOf("  smoke-windows:\n");
  const [before, job, after] = [
    real.slice(0, at),
    real.slice(at, end),
    real.slice(end),
  ];
  const engines = "^1.107.0";

  const oldHash =
    "9cf13545117c297dce550eb187795c608a6bdad1d6acbc8450daceb6e06cbdbd";
  const newHash =
    "c1deb877948ed2fc6245ed022871e965c75111387ca7a379006008d5386e8255";
  const name = "name: Smoke tests (${{ matrix.label }} VS Code)";

  /** The first line of what each problem says. */
  const problemsOf = (text: string, accepted = engines): string[] =>
    findSmokeProblems(text, accepted).map(
      (problem) => problem.split("\n")[0] ?? "",
    );
  const step = (title: string): string => `step "${title}" must hold only: `;
  const starts = (problems: string[], wanted: readonly string[]): void => {
    expect(problems).toHaveLength(wanted.length);
    wanted.forEach((start, place) => {
      expect(problems[place]?.startsWith(start), problems[place]).toBe(true);
    });
  };
  const none = 'no job named "Smoke tests (${{ matrix.label }} VS Code)"';
  const wrongSteps = "the steps must be exactly, in this order:";
  const keep = (label: string) => `the matrix must keep the ${label} entry:`;
  const strategy = "the strategy must be exactly:";
  const notInJob = (line: string) => `not allowed in the smoke job: ${line}`;
  const fileKey = (line: string) => `can change or hide the test run: ${line}`;
  const onlyDownload = (line: string) =>
    `only the downloaded file may be cached: ${line}`;
  const needs = (lowest: string) =>
    `engines.vscode is ^${lowest}, so the oldest VS Code in the job must be ${lowest}`;

  const download = step("Download VS Code (does nothing when cached)");
  const check = step("Check the VS Code download");
  const windows = step("Check the extension in VS Code");

  it("accepts the workflow as it is, with LF or CRLF", () => {
    expect(at).toBeGreaterThan(0);
    expect(findSmokeProblems(real, engines)).toEqual([]);
    expect(findSmokeProblems(real.replace(/\n/g, "\r\n"), engines)).toEqual([]);
  });

  const runsOn = "    runs-on: ubuntu-latest\n";
  const jobWith = (line: string) => `${runsOn}    ${line}\n`;
  const lastLine = "pnpm check:extension\n";
  const unpack = "      - name: Unpack VS Code\n";

  const bad: [string, string, string, string[]][] = [
    ["the job is gone", job, "", [none]],
    ["the job has another name", name, "name: Smoke tests", [none]],
    [
      "the job is conditional",
      runsOn,
      jobWith("if: false"),
      [notInJob("if: false")],
    ],
    [
      "the job may fail",
      runsOn,
      jobWith("continue-on-error: true"),
      [notInJob("continue-on-error: true")],
    ],
    [
      "the job waits for another",
      runsOn,
      jobWith("needs: test"),
      [notInJob("needs: test")],
    ],
    [
      "the job asks for permissions",
      runsOn,
      jobWith("permissions: write-all"),
      [notInJob("permissions: write-all")],
    ],
    [
      "the job changes the shell",
      runsOn,
      jobWith("defaults: { run: { shell: 'bash {0} || true' } }"),
      [notInJob("defaults: { run: { shell: 'bash {0} || true' } }")],
    ],
    [
      "the job runs elsewhere",
      runsOn,
      "    runs-on: self-hosted\n",
      [notInJob("runs-on: self-hosted")],
    ],
    [
      "the oldest version is dropped",
      `          - label: oldest\n            version: "1.107.0"\n            sha256: ${oldHash}\n`,
      "",
      [keep("oldest"), needs("1.107.0")],
    ],
    [
      "the newer version is dropped",
      `          - label: newer\n            version: "1.151.1"\n            sha256: ${newHash}\n`,
      "",
      [keep("newer")],
    ],
    ["a version is changed", '"1.151.1"', '"1.150.0"', [keep("newer")]],
    ["a hash is changed", newHash, oldHash, [keep("newer")]],
    ["a label is changed", "label: newer", "label: latest", [keep("newer")]],
    [
      "an entry is left out of the runs",
      "        include:",
      "        exclude: [{ label: oldest }]\n        include:",
      [strategy],
    ],
    [
      "one failure stops the other run",
      "fail-fast: false",
      "fail-fast: true",
      [strategy],
    ],
    ["a step is gone", unpack, "      - name: Unpack\n", [wrongSteps]],
    ["a step is added", unpack, `      - run: echo\n${unpack}`, [wrongSteps]],
    [
      "the download allows other protocols",
      " --proto-redir '=https'",
      "",
      [download],
    ],
    [
      "the download is not checked",
      "--check --strict",
      "--check --strict || true",
      [check],
    ],
    [
      "the window check ignores failure",
      lastLine,
      "pnpm check:extension || true\n",
      [windows],
    ],
    [
      "the window check is conditional",
      lastLine,
      `${lastLine}        if: false\n`,
      [windows],
    ],
    [
      "the window check may fail",
      lastLine,
      `${lastLine}        continue-on-error: true\n`,
      [windows],
    ],
    [
      "the unpacked program is cached",
      "path: .cache/vscode.tar.gz",
      "path: ${{ runner.temp }}/vscode",
      [
        step("Cache the VS Code download"),
        onlyDownload("path: ${{ runner.temp }}/vscode"),
      ],
    ],
    [
      "another action does the caching",
      "uses: actions/cache@",
      "uses: other/cache@",
      [step("Cache the VS Code download")],
    ],
    [
      "the checkout keeps its token",
      "persist-credentials: false",
      "persist-credentials: true",
      [step("Check out the code")],
    ],
    [
      "the sandbox is turned off",
      "xvfb-run --auto-servernum",
      "xvfb-run --no-sandbox --auto-servernum",
      ["the sandbox must stay on: ", windows],
    ],
  ];
  it.each(bad)("reports when %s", (_why, from, to, wanted) => {
    // A function keeps `$` in the new text as it is.
    const changed = before + job.replace(from, () => to) + after;
    expect(changed).not.toBe(real);
    starts(problemsOf(changed), wanted);
  });

  it.each([
    "env:",
    "defaults:",
    "? env",
    "&a env:",
    "!!str env:",
    '"\\x65nv":',
    "---",
  ])("reports %s for the whole file", (line) => {
    const changed = real.replace("jobs:\n", `${line}\n  A: b\njobs:\n`);
    starts(problemsOf(changed), [fileKey(line)]);
  });

  it.each(["run-name: |", "name: |"])(
    "reports a removed job that is only left as text under %s",
    (line) => {
      starts(problemsOf(`${line}\n${job}${before}${after}`), [fileKey(line)]);
    },
  );

  it("reports a key hidden behind a comment that ends in a lone CR", () => {
    const line = "continue-on-error: true";
    const hidden = `${runsOn}    # note\r    ${line}\n`;
    const changed = before + job.replace(runsOn, () => hidden) + after;
    starts(problemsOf(changed), [notInJob(line)]);
  });

  it("reports a sandbox turned off in another job", () => {
    const changed = real.replace("run: pnpm lint", "run: code --no-sandbox");
    starts(problemsOf(changed), ["the sandbox must stay on: "]);
  });

  it("reports when the extension accepts another lowest version", () => {
    starts(problemsOf(real, "^1.108.0"), [needs("1.108.0")]);
    starts(problemsOf(real, ">=1.0.0"), ["engines.vscode must be ^"]);
  });
});

describe("every job's guard", () => {
  const real = readFileSync(
    new URL("../../.github/workflows/ci.yml", import.meta.url),
    "utf8",
  ).replace(/\r\n/g, "\n");
  const guards = [
    ["checks", findAuditProblems],
    ["oldest-git", findOldestGitProblems],
    ["smoke", (text: string) => findSmokeProblems(text, "^1.107.0")],
    [
      "smoke-windows",
      (text: string) => findWindowsSmokeProblems(text, "^1.107.0"),
    ],
  ] as const;

  it.each(guards)(
    "reports the job %s when only a copy of it is left as text",
    (key, findProblems) => {
      expect(findProblems(real)).toEqual([]);
      const start = real.indexOf(`  ${key}:\n`);
      expect(start).toBeGreaterThan(0);
      const next = /\n\n {2}\S/.exec(real.slice(start));
      const job = real.slice(start, next ? start + next.index + 1 : undefined);
      const copy = job.slice(job.indexOf("\n") + 1);
      const changed = real
        .replace(job, "")
        .replace(
          /^( {2}group: ).*\n/m,
          (_line, name) => `${String(name)}|\n${copy}`,
        );
      expect(findProblems(changed)[0]).toMatch(/^can hide a removed job: /);
    },
  );

  it.each([0x0d, 0x85, 0x2028, 0x2029])(
    "reports a key hidden in a comment behind character %i",
    (code) => {
      const line = "continue-on-error: true";
      for (const [key, findProblems] of guards) {
        const hidden = `  ${key}:\n    # note${String.fromCodePoint(code)}    ${line}\n`;
        const found = findProblems(real.replace(`  ${key}:\n`, () => hidden));
        expect(found).toHaveLength(1);
        expect(found[0]).toContain(line);
      }
    },
  );
});

describe("findWindowsSmokeProblems", () => {
  const real = readFileSync(
    new URL("../../.github/workflows/ci.yml", import.meta.url),
    "utf8",
  ).replace(/\r\n/g, "\n");
  const at = real.indexOf("  smoke-windows:\n");
  const [before, job] = [real.slice(0, at), real.slice(at)];
  const engines = "^1.107.0";

  const oldHash =
    "9ff926a0cabc98e356f66d64c0e068cf1252caa841215e4d951c2301f7e74fa1";
  const newHash =
    "4e6ab3d7468ea9c0aeb743c81a38af44031605be9e410f62d6f830ed5e46d75a";
  const jobName = "name: Smoke tests on Windows (${{ matrix.label }} VS Code)";

  /** The first line of what each problem says, the same with LF and CRLF. */
  const problemsOf = (text: string, accepted = engines): string[] => {
    const found = findWindowsSmokeProblems(text, accepted);
    const crlf = text.replace(/\n/g, "\r\n");
    expect(findWindowsSmokeProblems(crlf, accepted)).toEqual(found);
    return found.map((problem) => problem.split("\n")[0] ?? "");
  };
  /** The workflow with one change to the Windows job. */
  const changedJob = (from: string, to: string): string => {
    // A function keeps `$` in the new text as it is.
    const changed = before + job.replace(from, () => to);
    expect(changed).not.toBe(real);
    return changed;
  };
  const step = (title: string): string => `step "${title}" must hold only: `;
  const starts = (problems: string[], wanted: readonly string[]): void => {
    expect(problems).toHaveLength(wanted.length);
    wanted.forEach((start, place) => {
      expect(problems[place]?.startsWith(start), problems[place]).toBe(true);
    });
  };
  const none = `no job named "${jobName.slice("name: ".length)}"`;
  const wrongSteps = "the steps must be exactly, in this order:";
  const keep = (label: string) => `the matrix must keep the ${label} entry:`;
  const strategy = "the strategy must be exactly:";
  const defaults = "the defaults of the Windows smoke job must be exactly:";
  const notInJob = (line: string) =>
    `not allowed in the Windows smoke job: ${line}`;
  const fileKey = (line: string) => `can change or hide the test run: ${line}`;
  const needs =
    "engines.vscode is ^1.107.0, so the oldest VS Code in the job must be 1.107.0";

  it("accepts the workflow as it is, with LF or CRLF", () => {
    expect(at).toBeGreaterThan(0);
    expect(problemsOf(real)).toEqual([]);
  });

  const titles = [...job.matchAll(/^ {6}- name: (.*)$/gm)].map(
    (match) => match[1] ?? "",
  );
  /** The job with `change` made to the lines of one step. */
  const changedStep = (title: string, change: (body: string) => string) => {
    const start = job.indexOf(`      - name: ${title}\n`);
    const next = job.indexOf("\n      ", job.indexOf("\n", start) + 1);
    let end = next;
    // The step goes on while the lines are indented further than its name.
    while (end !== -1 && job[end + 7] === " ") {
      end = job.indexOf("\n      ", end + 1);
    }
    const body = job.slice(start, end === -1 ? undefined : end).trimEnd();
    return changedJob(body, change(body));
  };

  it("knows every step", () => {
    expect(titles).toHaveLength(11);
  });

  it.each(titles)("reports weakenings of the step %s", (title) => {
    for (const line of [
      "if: false",
      "continue-on-error: true",
      "shell: bash {0} || true",
      "env: { GITHUB_ACTIONS: 'true' }",
      "env: { RUNNER_ENVIRONMENT: github-hosted }",
      "working-directory: scripts",
    ]) {
      const changed = changedStep(title, (body) => `${body}\n        ${line}`);
      starts(problemsOf(changed), [step(title)]);
    }
  });

  const commands = job
    .slice(job.indexOf("    steps:\n"))
    .split("\n")
    .filter((line) => /^ {8}run: [^|]|^ {10}\S/.test(line))
    .filter(
      (line) => !/^ {10}(persist|node|package|path|key|VERSION|SHA)/.test(line),
    );

  it.each(commands)("reports a failure ignored after %s", (line) => {
    const found = problemsOf(changedJob(line, `${line} || true`));
    starts(found.slice(0, 1), ["step "]);
  });

  const runsOn = "    runs-on: windows-latest\n";
  const jobWith = (line: string) => `${runsOn}    ${line}\n`;
  const lastLine = "pnpm check:extension\n";
  const stepAt = (title: string) => {
    const start = job.indexOf(`      - name: ${title}\n`);
    return job.slice(start, job.indexOf("      - name: ", start + 1));
  };
  const hashStep = stepAt("Check the VS Code download");
  const unpackStep = job.slice(
    job.indexOf("      - name: Unpack VS Code\n"),
    job.indexOf("      # Newer versions"),
  );

  const bad: [string, string, string, string[]][] = [
    ["the job is gone", job, "", [none]],
    ["the job has another name", jobName, "name: Smoke tests", [none]],
    [
      "the job is conditional",
      runsOn,
      jobWith("if: false"),
      [notInJob("if: false")],
    ],
    [
      "the job may fail",
      runsOn,
      jobWith("continue-on-error: true"),
      [notInJob("continue-on-error: true")],
    ],
    [
      "the job waits for another",
      runsOn,
      jobWith("needs: test"),
      [notInJob("needs: test")],
    ],
    [
      "the job asks for permissions",
      runsOn,
      jobWith("permissions: write-all"),
      [notInJob("permissions: write-all")],
    ],
    [
      "the job sets variables",
      runsOn,
      jobWith("env: { GITHUB_ACTIONS: 'true' }"),
      [notInJob("env: { GITHUB_ACTIONS: 'true' }")],
    ],
    [
      "the job runs on another system",
      runsOn,
      "    runs-on: ubuntu-latest\n",
      [notInJob("runs-on: ubuntu-latest")],
    ],
    [
      "the job runs on another machine",
      runsOn,
      "    runs-on: self-hosted\n",
      [notInJob("runs-on: self-hosted")],
    ],
    [
      "the job may take for ever",
      "timeout-minutes: 20",
      "timeout-minutes: 360",
      [notInJob("timeout-minutes: 360")],
    ],
    ["the job uses another shell", "shell: bash", "shell: pwsh", [defaults]],
    [
      "the job's shell ignores failure",
      "shell: bash",
      "shell: bash {0} || true",
      [defaults],
    ],
    [
      "the job's steps run elsewhere",
      "shell: bash",
      "shell: bash\n        working-directory: scripts",
      [defaults],
    ],
    [
      "the oldest version is dropped",
      `          - label: oldest\n            version: "1.107.0"\n            sha256: ${oldHash}\n`,
      "",
      [keep("oldest"), needs],
    ],
    [
      "the newer version is dropped",
      `          - label: newer\n            version: "1.151.1"\n            sha256: ${newHash}\n`,
      "",
      [keep("newer")],
    ],
    ["a version is changed", '"1.151.1"', '"1.150.0"', [keep("newer")]],
    ["a hash is changed", newHash, oldHash, [keep("newer")]],
    ["a label is changed", "label: newer", "label: latest", [keep("newer")]],
    [
      "an entry is left out of the runs",
      "        include:",
      "        exclude: [{ label: oldest }]\n        include:",
      [strategy],
    ],
    [
      "one failure stops the other run",
      "fail-fast: false",
      "fail-fast: true",
      [strategy],
    ],
    [
      "the hash is checked after unpacking",
      hashStep + unpackStep,
      unpackStep + hashStep,
      [wrongSteps],
    ],
    ["the hash is not checked", hashStep, "", [wrongSteps]],
    [
      "a step is added",
      "      - name: Unpack VS Code\n",
      "      - run: echo\n      - name: Unpack VS Code\n",
      [wrongSteps],
    ],
    [
      "the download allows other protocols",
      " --proto-redir '=https'",
      "",
      [step("Download VS Code (does nothing when cached)")],
    ],
    [
      "the download is not over https",
      '"https://update',
      '"http://update',
      [step("Download VS Code (does nothing when cached)")],
    ],
    [
      "it is unpacked in the checkout",
      '-C "$(cygpath -w "$RUNNER_TEMP/vscode")"',
      "-C .",
      [step("Unpack VS Code")],
    ],
    [
      "more than one product file is taken",
      "-eq 1",
      "-ge 1",
      [step("Check that VS Code is the pinned version")],
    ],
    [
      "the unpacked program is cached",
      "path: .cache/vscode.zip",
      "path: ${{ runner.temp }}/vscode",
      [
        step("Cache the VS Code download"),
        "only the downloaded file may be cached: path: ${{ runner.temp }}/vscode",
      ],
    ],
    [
      "another action does the caching",
      "uses: actions/cache@",
      "uses: other/cache@",
      [step("Cache the VS Code download")],
    ],
    [
      "the checkout keeps its token",
      "persist-credentials: false",
      "persist-credentials: true",
      [step("Check out the code")],
    ],
    [
      "the sandbox is turned off",
      lastLine,
      "pnpm check:extension --no-sandbox\n",
      ["the sandbox must stay on: ", step("Check the extension in VS Code")],
    ],
    [
      "the check is told where it runs",
      "run: TULIS_VSCODE=",
      "run: GITHUB_ACTIONS=true TULIS_VSCODE=",
      [step("Check the extension in VS Code")],
    ],
  ];
  it.each(bad)("reports when %s", (_why, from, to, wanted) => {
    starts(problemsOf(changedJob(from, to)), wanted);
  });

  it.each(["env:", "defaults:", "---"])("reports %s for the file", (line) => {
    const changed = real.replace("jobs:\n", `${line}\n  A: b\njobs:\n`);
    starts(problemsOf(changed), [fileKey(line)]);
  });

  it("reports when the extension accepts another lowest version", () => {
    starts(problemsOf(real, "^1.108.0"), [
      "engines.vscode is ^1.108.0, so the oldest VS Code in the job must be 1.108.0",
    ]);
  });
});
