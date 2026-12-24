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
const ENV_KEY = /^["']?env["']? *:/;
// Any mention counts, so one-line `with: { path: ... }` is caught too.
const PATH_KEY = /\bpath\b["']? *:/;
const CACHED_PATH = "path: .cache/git-2.25.0.tar.xz";

function splitLines(text: string): string[] {
  return text.split(/\r?\n/);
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

/** The trimmed lines with exactly this indent. */
function linesAt(lines: readonly string[], indent: number): string[] {
  return lines
    .filter((line) => indentOf(line) === indent)
    .map((line) => line.trim());
}

/** What is wrong when a step holds more or less than its command. */
function findCommandProblem(
  body: readonly string[],
  name: string,
  command: string,
): string | null {
  return body.length === 1 && body[0]?.trim() === `run: ${command}`
    ? null
    : `step "${name}" must hold only: run: ${command}`;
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

  const problems = [...linesAt(lines, 0), ...linesAt(job, 4)]
    .filter((line) => LETS_FAILURE_PASS.test(line))
    .map((line) => `can let a failed audit pass: ${line}`);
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

/** What is wrong with the steps of the oldest git job. */
function findOldestGitStepProblems(job: readonly string[]): string[] {
  const steps = stepsOf(job);
  const expected = OLDEST_GIT_STEPS.map(({ name }) => `- name: ${name}`);
  if (steps.map(({ title }) => title).join("\n") !== expected.join("\n")) {
    return [
      `the steps must be exactly, in this order:\n${expected.join("\n")}`,
    ];
  }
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
    ...linesAt(lines, 0)
      .filter((line) => LETS_FAILURE_PASS.test(line) || ENV_KEY.test(line))
      .map((line) => `can change or hide the test run: ${line}`),
    ...linesAt(job, 4)
      .filter((line) => !OLDEST_GIT_JOB_KEY.test(line))
      .map((line) => `not allowed in the oldest git job: ${line}`),
    ...findOldestGitStepProblems(job),
    ...job
      .map((line) => line.trim())
      .filter((line) => PATH_KEY.test(line) && line !== CACHED_PATH)
      .map((line) => `only the downloaded source may be cached: ${line}`),
  ];
}
