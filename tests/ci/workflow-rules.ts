// Rules for the CI guard. They check GitHub Actions workflow files line by
// line with simple regexes, because no YAML parser is allowed.

export interface WorkflowFinding {
  line: number; // 1-based
  text: string; // the trimmed line
}

const USES_LINE = /^(?:- +)?uses:(.*)$/;

// owner/repo or owner/repo/sub/path, then @ and a 40 character lowercase hex
// SHA, optionally quoted, optionally followed by spaces and a comment.
const PINNED_VALUE =
  /^(["']?)[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+(?:\/[A-Za-z0-9_./-]+)?@[0-9a-f]{40}\1(?: +#.*)?$/;

const WRITE_VALUE = /^(?:- +)?[A-Za-z0-9_-]+: +(["']?)write\1(?: +#.*)?$/;
// Catches write-all and one-line maps such as `permissions: { contents: write }`.
const PERMISSIONS_WITH_WRITE = /^(?:- +)?permissions:[^#]*\bwrite/;

const TOP_LEVEL_BLOCK = /^permissions: *(?:#.*)?$/;
const TOP_LEVEL_READ_ALL = /^permissions: +(?:read-all|\{\})(?: +#.*)? *$/;

// The job and the steps that stop a dependency with a known problem.
const AUDIT_JOB = "Lint and audit";
const AUDIT_STEPS = [
  {
    name: "Audit production dependencies",
    command: "pnpm audit --prod --audit-level high",
  },
  {
    name: "Audit development tools",
    command: "pnpm audit --audit-level high",
  },
];
// A key that can skip a job, or let it pass although a command in it failed.
// A job that `needs` a failed or skipped one is skipped, and GitHub counts a
// skipped job as passed.
const LETS_FAILURE_PASS =
  /^["']?(?:if|continue-on-error|defaults|needs)["']? *:/;

// The job that runs the tests on the oldest git Tulis accepts.
const OLDEST_GIT_JOB = "Test (oldest git)";
// All its steps, in order. A step with a command must hold only that command.
const OLDEST_GIT_STEPS: readonly { name: string; command?: string }[] = [
  { name: "Check out the code" },
  { name: "Set up pnpm (version from package.json)" },
  { name: "Set up Node (version from .node-version)" },
  { name: "Install dependencies" },
  { name: "Cache the git 2.25.0 source" },
  { name: "Download the git 2.25.0 source (does nothing when cached)" },
  {
    name: "Check the git 2.25.0 source",
    command:
      'echo "c060291a3ffb43d7c99f4aa5c4d37d3751cf6bca683e7344ea407ea504d9a8d0  ' +
      '.cache/git-2.25.0.tar.xz" | sha256sum --check --strict',
  },
  { name: "Build git 2.25.0" },
  {
    name: "Use git 2.25.0 from here on",
    command: 'echo "$RUNNER_TEMP/oldest-git/bin" >> "$GITHUB_PATH"',
  },
  {
    name: "Check that git is 2.25.0",
    command: 'test "$(git --version)" = "git version 2.25.0"',
  },
  {
    name: "Run the engine and command tests",
    command: "pnpm exec vitest run packages",
  },
];
const OLDEST_GIT_JOB_KEY =
  /^(?:name: .*|runs-on: ubuntu-latest|timeout-minutes: .*|steps:)$/;
// A list of what may be there, because YAML can write a key such as `env` in
// many ways. A block of text (`name: |`) could hold a copy of a removed job.
const FILE_LINE = /^(?:name: \w+|(?:on|permissions|concurrency|jobs):)$/;
// Any mention counts, so one-line `with: { path: ... }` is caught too.
const PATH_KEY = /\bpath\b["']? *:/;
const CACHED_PATH = "path: .cache/git-2.25.0.tar.xz";

// YAML ends a line at a lone \r too, and YAML 1.1 at three more characters, so
// text after one of them is not hidden here.
function splitLines(text: string): string[] {
  return text.split(/\r\n|[\r\n\x85\u2028\u2029]/);
}

function indentOf(line: string): number {
  return line.length - line.trimStart().length;
}

/** The lines under `lines[start]`: those indented further than it. */
function blockUnder(lines: readonly string[], start: number): string[] {
  const indent = indentOf(lines[start] ?? "");
  const end = lines.findIndex(
    (line, index) => index > start && indentOf(line) <= indent,
  );
  return lines.slice(start + 1, end === -1 ? lines.length : end);
}

export function findUnpinnedActions(text: string): WorkflowFinding[] {
  const findings: WorkflowFinding[] = [];
  splitLines(text).forEach((raw, index) => {
    const trimmed = raw.trim();
    const match = USES_LINE.exec(trimmed);
    if (match === null) return;
    const value = (match[1] ?? "").trim();
    if (!PINNED_VALUE.test(value)) {
      findings.push({ line: index + 1, text: trimmed });
    }
  });
  return findings;
}

export function findWritePermissions(text: string): WorkflowFinding[] {
  const findings: WorkflowFinding[] = [];
  splitLines(text).forEach((raw, index) => {
    const trimmed = raw.trim();
    if (WRITE_VALUE.test(trimmed) || PERMISSIONS_WITH_WRITE.test(trimmed)) {
      findings.push({ line: index + 1, text: trimmed });
    }
  });
  return findings;
}

export function hasTopLevelReadPermissions(text: string): boolean {
  return splitLines(text).some(
    (line) => TOP_LEVEL_BLOCK.test(line) || TOP_LEVEL_READ_ALL.test(line),
  );
}

/** The lines that are not blank or only a comment. */
function codeLines(text: string): string[] {
  return splitLines(text).filter((line) => {
    const trimmed = line.trim();
    return trimmed !== "" && !trimmed.startsWith("#");
  });
}

/** The lines of the job with this `name:`, or null when there is none. */
function findJob(lines: readonly string[], name: string): string[] | null {
  const nameAt = lines.findIndex(
    (line) => line.trimEnd() === `    name: ${name}`,
  );
  const jobAt = lines
    .slice(0, Math.max(nameAt, 0))
    .findLastIndex((line) => indentOf(line) === 2);
  return jobAt === -1 ? null : blockUnder(lines, jobAt);
}

/**
 * What is not a plain setting under the file's `concurrency:`. Its group can be
 * a text of many lines, which could hold a copy of a removed job.
 */
function findHiddenText(lines: readonly string[]): string[] {
  const at = lines.findIndex((line) => line.startsWith("concurrency:"));
  if (at === -1) return [];
  return blockUnder(lines, at)
    .filter((line) => indentOf(line) !== 2)
    .map((line) => `can hide a removed job: ${line.trim()}`);
}

/** The trimmed lines with exactly this indent. */
function linesAt(lines: readonly string[], indent: number): string[] {
  return lines
    .filter((line) => indentOf(line) === indent)
    .map((line) => line.trim());
}

/** What is wrong when a step holds more or less than these lines. */
function findBodyProblem(
  body: readonly string[],
  name: string,
  expected: readonly (string | RegExp)[],
): string | null {
  const same =
    body.length === expected.length &&
    expected.every((wanted, at) => {
      const line = body[at]?.trim() ?? "";
      return typeof wanted === "string" ? line === wanted : wanted.test(line);
    });
  const shown = expected.map((wanted) =>
    typeof wanted === "string" ? wanted : wanted.source,
  );
  return same ? null : `step "${name}" must hold only: ${shown.join("\n")}`;
}

/** What is wrong when a step holds more or less than its command. */
function findCommandProblem(
  body: readonly string[],
  name: string,
  command: string,
): string | null {
  return findBodyProblem(body, name, [`run: ${command}`]);
}

/**
 * Why a failed dependency audit might not fail the build. Each audit step must
 * hold its command and nothing else, so no `|| true`, `if:` or
 * `continue-on-error:` can be added to it.
 */
export function findAuditProblems(text: string): string[] {
  const lines = codeLines(text);
  const job = findJob(lines, AUDIT_JOB);
  if (job === null) return [`no job named "${AUDIT_JOB}"`];

  const problems = [
    ...findHiddenText(lines),
    ...[...linesAt(lines, 0), ...linesAt(job, 4)]
      .filter((line) => LETS_FAILURE_PASS.test(line))
      .map((line) => `can let a failed audit pass: ${line}`),
  ];
  for (const { name, command } of AUDIT_STEPS) {
    const at = job.findIndex((line) => line.trim() === `- name: ${name}`);
    const problem =
      at === -1
        ? `no step "${name}"`
        : findCommandProblem(blockUnder(job, at), name, command);
    if (problem !== null) problems.push(problem);
  }
  return problems;
}

/** The job's steps, each as its `- ` line and the lines under it. */
function stepsOf(job: readonly string[]): { title: string; body: string[] }[] {
  const all = blockUnder(job, job.indexOf("    steps:"));
  const indent = indentOf(all[0] ?? "");
  return all.flatMap((line, at) =>
    indentOf(line) === indent
      ? [{ title: line.trim(), body: blockUnder(all, at) }]
      : [],
  );
}

/** What is wrong when the job's steps are not these, in this order. */
function findStepListProblem(
  steps: readonly { title: string }[],
  names: readonly { name: string }[],
): string | null {
  const expected = names.map(({ name }) => `- name: ${name}`);
  return steps.map(({ title }) => title).join("\n") === expected.join("\n")
    ? null
    : `the steps must be exactly, in this order:\n${expected.join("\n")}`;
}

/** Settings for the whole file that reach into every job's steps. */
function findFileOverrides(lines: readonly string[]): string[] {
  return [
    ...linesAt(lines, 0)
      .filter((line) => !FILE_LINE.test(line))
      .map((line) => `can change or hide the test run: ${line}`),
    ...findHiddenText(lines),
  ];
}

/** Paths, other than the download's, that the job would keep or restore. */
function findOtherPaths(
  job: readonly string[],
  cached: string,
  download: string,
): string[] {
  return job
    .map((line) => line.trim())
    .filter((line) => PATH_KEY.test(line) && line !== cached)
    .map((line) => `only the downloaded ${download} may be cached: ${line}`);
}

/** What is wrong with the steps of the oldest git job. */
function findOldestGitStepProblems(job: readonly string[]): string[] {
  const steps = stepsOf(job);
  const order = findStepListProblem(steps, OLDEST_GIT_STEPS);
  if (order !== null) return [order];
  return OLDEST_GIT_STEPS.flatMap(({ name, command }, at) => {
    if (command === undefined) return [];
    return findCommandProblem(steps[at]?.body ?? [], name, command) ?? [];
  });
}

/**
 * Why the tests might not run on the oldest git, or might fail without failing
 * the build. The downloaded source must be checked before it is built, and only
 * that download may be cached: a cached build would skip the check.
 */
export function findOldestGitProblems(text: string): string[] {
  const lines = codeLines(text);
  const job = findJob(lines, OLDEST_GIT_JOB);
  if (job === null) return [`no job named "${OLDEST_GIT_JOB}"`];

  return [
    ...findFileOverrides(lines),
    ...linesAt(job, 4)
      .filter((line) => !OLDEST_GIT_JOB_KEY.test(line))
      .map((line) => `not allowed in the oldest git job: ${line}`),
    ...findOldestGitStepProblems(job),
    ...findOtherPaths(job, CACHED_PATH, "source"),
  ];
}

// The jobs that load the extension in a real VS Code: one on Linux and one on
// Windows, described alike.

interface Step {
  readonly name: string;
  /** Everything the step holds. */
  readonly body: readonly (string | RegExp)[];
}

interface Version {
  readonly label: string;
  readonly version: string;
  readonly sha256: string;
}

interface SmokeJob {
  readonly name: string;
  /** How the messages call the job. */
  readonly called: string;
  readonly keys: readonly string[];
  /** What the job's `defaults:` holds, for a job that has one. */
  readonly defaults?: readonly string[];
  readonly versions: readonly Version[];
  readonly cachedPath: string;
  readonly steps: readonly Step[];
}

/** Any commit of this action: the pin itself is checked for every workflow. */
const action = (name: string): RegExp =>
  new RegExp(`^uses: ${name}@[0-9a-f]{40}(?: +#.*)?$`);

const versionEnv = ["env:", "VERSION: ${{ matrix.version }}"];

/** The steps up to the unpacked download, which both jobs take alike. */
function downloadSteps(file: string, platform: string): Step[] {
  return [
    {
      name: "Check out the code",
      body: [action("actions/checkout"), "with:", "persist-credentials: false"],
    },
    {
      name: "Set up pnpm (version from package.json)",
      body: [action("pnpm/action-setup")],
    },
    {
      name: "Set up Node (version from .node-version)",
      body: [
        action("actions/setup-node"),
        "with:",
        "node-version-file: .node-version",
        "package-manager-cache: false",
      ],
    },
    {
      name: "Install dependencies",
      body: ["run: pnpm install --frozen-lockfile"],
    },
    {
      name: "Type check (also builds what the window check needs)",
      body: ["run: pnpm typecheck"],
    },
    {
      name: "Cache the VS Code download",
      body: [
        action("actions/cache"),
        "with:",
        `path: ${file}`,
        "key: vscode-${{ matrix.sha256 }}",
      ],
    },
    {
      name: "Download VS Code (does nothing when cached)",
      body: [
        ...versionEnv,
        "run: |",
        "mkdir -p .cache",
        `test -f ${file} || curl --fail --silent --show-error ` +
          "--location --proto '=https' --proto-redir '=https' --retry 5 " +
          `--retry-all-errors --max-time 300 --output ${file} ` +
          `"https://update.code.visualstudio.com/$VERSION/${platform}/stable"`,
      ],
    },
    {
      name: "Check the VS Code download",
      body: [
        "env:",
        "SHA256: ${{ matrix.sha256 }}",
        `run: echo "$SHA256  ${file}" | sha256sum --check --strict`,
      ],
    },
  ];
}

const LINUX_SMOKE: SmokeJob = {
  name: "Smoke tests (${{ matrix.label }} VS Code)",
  called: "smoke job",
  keys: ["runs-on: ubuntu-latest", "timeout-minutes: 15"],
  versions: [
    {
      label: "oldest",
      version: "1.107.0",
      sha256:
        "9cf13545117c297dce550eb187795c608a6bdad1d6acbc8450daceb6e06cbdbd",
    },
    {
      label: "newer",
      version: "1.151.1",
      sha256:
        "c1deb877948ed2fc6245ed022871e965c75111387ca7a379006008d5386e8255",
    },
  ],
  cachedPath: ".cache/vscode.tar.gz",
  steps: [
    ...downloadSteps(".cache/vscode.tar.gz", "linux-x64"),
    {
      name: "Unpack VS Code",
      body: [
        "run: |",
        'mkdir "$RUNNER_TEMP/vscode"',
        'tar -xzf .cache/vscode.tar.gz -C "$RUNNER_TEMP/vscode" --strip-components=1',
      ],
    },
    {
      name: "Let Chrome's sandbox work",
      body: [
        "run: |",
        'sudo chown root:root "$RUNNER_TEMP/vscode/chrome-sandbox"',
        'sudo chmod 4755 "$RUNNER_TEMP/vscode/chrome-sandbox"',
      ],
    },
    {
      name: "Check that VS Code is the pinned version",
      body: [
        ...versionEnv,
        'run: test "$(jq -r .version "$RUNNER_TEMP/vscode/resources/app/product.json")" = "$VERSION"',
      ],
    },
    {
      name: "Check the extension in VS Code",
      body: [
        'run: TULIS_VSCODE="$RUNNER_TEMP/vscode/code" xvfb-run --auto-servernum ' +
          "--server-args='-screen 0 1280x960x24' pnpm check:extension",
      ],
    },
  ],
};

const HEX = "$hex".repeat(10);

// The check starts on Windows only on GitHub's own machines, which it knows by
// settings GitHub makes. Every line of the job is pinned, so none sets them.
const WINDOWS_SMOKE: SmokeJob = {
  name: "Smoke tests on Windows (${{ matrix.label }} VS Code)",
  called: "Windows smoke job",
  keys: ["runs-on: windows-latest", "timeout-minutes: 20", "defaults:"],
  defaults: ["run:", "shell: bash"],
  versions: [
    {
      label: "oldest",
      version: "1.107.0",
      sha256:
        "9ff926a0cabc98e356f66d64c0e068cf1252caa841215e4d951c2301f7e74fa1",
    },
    {
      label: "newer",
      version: "1.151.1",
      sha256:
        "4e6ab3d7468ea9c0aeb743c81a38af44031605be9e410f62d6f830ed5e46d75a",
    },
  ],
  cachedPath: ".cache/vscode.zip",
  steps: [
    ...downloadSteps(".cache/vscode.zip", "win32-x64-archive"),
    {
      name: "Unpack VS Code",
      body: [
        "run: |",
        'mkdir "$RUNNER_TEMP/vscode"',
        '/c/Windows/System32/tar.exe -xf .cache/vscode.zip -C "$(cygpath -w "$RUNNER_TEMP/vscode")"',
      ],
    },
    {
      name: "Check that VS Code is the pinned version",
      body: [
        ...versionEnv,
        "run: |",
        "shopt -s nullglob",
        'root="$(cygpath -u "$RUNNER_TEMP/vscode")"',
        'hex="[0-9a-fA-F]"',
        `files=("$root"/resources/app/product.jso[n] "$root"/${HEX}/resources/app/product.json)`,
        'test "${#files[@]}" -eq 1',
        'test "$(jq -j .version "${files[0]}")" = "$VERSION"',
      ],
    },
    {
      name: "Check the extension in VS Code",
      body: [
        'run: TULIS_VSCODE="$(cygpath -w "$RUNNER_TEMP/vscode/Code.exe")" pnpm check:extension',
      ],
    },
  ],
};

/** What is wrong with the two versions a job runs on. */
function findSmokeMatrixProblems(
  { versions }: SmokeJob,
  strategy: readonly string[],
): string[] {
  const entries = versions.map(({ label, version, sha256 }) => [
    `- label: ${label}`,
    `version: "${version}"`,
    `sha256: ${sha256}`,
  ]);
  const found = strategy.join("\n");
  const missing = entries.flatMap((entry, at) =>
    found.includes(entry.join("\n"))
      ? []
      : [
          `the matrix must keep the ${versions[at]?.label ?? ""} entry:\n${entry.join("\n")}`,
        ],
  );
  if (missing.length > 0) return missing;
  const expected = [
    "fail-fast: false",
    "matrix:",
    "include:",
    ...entries.flat(),
  ].join("\n");
  return found === expected
    ? []
    : [`the strategy must be exactly:\n${expected}`];
}

/** `engines` is what the extension's `engines.vscode` says. */
function findEngineProblems(
  strategy: readonly string[],
  engines: string,
): string[] {
  const lowest = /^\^(\d+\.\d+\.\d+)$/.exec(engines)?.[1];
  if (lowest === undefined) {
    return [`engines.vscode must be ^ and a whole version, not ${engines}`];
  }
  const at = strategy.indexOf("- label: oldest");
  const oldest = at === -1 ? undefined : strategy[at + 1];
  return oldest === `version: "${lowest}"`
    ? []
    : [
        `engines.vscode is ${engines}, so the oldest VS Code in the job must be ${lowest}`,
      ];
}

/** What is wrong with the steps of a smoke job. */
function findSmokeStepProblems(
  { steps: expected }: SmokeJob,
  job: readonly string[],
): string[] {
  const steps = stepsOf(job);
  const order = findStepListProblem(steps, expected);
  if (order !== null) return [order];
  return expected.flatMap(({ name, body }, at) => {
    return findBodyProblem(steps[at]?.body ?? [], name, body) ?? [];
  });
}

/** The trimmed lines under the job's key, none when it has no such key. */
function underKey(job: readonly string[], key: string): string[] {
  const at = job.indexOf(`    ${key}`);
  return at === -1 ? [] : blockUnder(job, at).map((line) => line.trim());
}

/** What is wrong with the job's `defaults:`, where it may have one. */
function findDefaultsProblems(
  { defaults, called }: SmokeJob,
  job: readonly string[],
): string[] {
  if (defaults === undefined) return [];
  const expected = defaults.join("\n");
  return underKey(job, "defaults:").join("\n") === expected
    ? []
    : [`the defaults of the ${called} must be exactly:\n${expected}`];
}

function findSmokeJobProblems(
  description: SmokeJob,
  text: string,
  engines: string,
): string[] {
  const { name, called, keys, cachedPath } = description;
  const lines = codeLines(text);
  const job = findJob(lines, name);
  if (job === null) return [`no job named "${name}"`];
  const strategy = underKey(job, "strategy:");
  const allowed = [`name: ${name}`, ...keys, "strategy:", "steps:"];

  return [
    ...findFileOverrides(lines),
    ...lines
      .filter((line) => line.includes("--no-sandbox"))
      .map((line) => `the sandbox must stay on: ${line.trim()}`),
    ...linesAt(job, 4)
      .filter((line) => !allowed.includes(line))
      .map((line) => `not allowed in the ${called}: ${line}`),
    ...findDefaultsProblems(description, job),
    ...findSmokeMatrixProblems(description, strategy),
    ...findEngineProblems(strategy, engines),
    ...findSmokeStepProblems(description, job),
    ...findOtherPaths(job, `path: ${cachedPath}`, "file"),
  ];
}

/**
 * Why the extension might not be checked in the pinned VS Code versions, or
 * might fail without failing the build.
 */
export function findSmokeProblems(text: string, engines: string): string[] {
  return findSmokeJobProblems(LINUX_SMOKE, text, engines);
}

/** The same for the job on Windows. */
export function findWindowsSmokeProblems(
  text: string,
  engines: string,
): string[] {
  return findSmokeJobProblems(WINDOWS_SMOKE, text, engines);
}
