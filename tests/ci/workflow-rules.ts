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

/**
 * Why a failed dependency audit might not fail the build. Each audit step must
 * hold its command and nothing else, so no `|| true`, `if:` or
 * `continue-on-error:` can be added to it.
 */
export function findAuditProblems(text: string): string[] {
  const lines = splitLines(text).filter((line) => {
    const trimmed = line.trim();
    return trimmed !== "" && !trimmed.startsWith("#");
  });
  const nameAt = lines.findIndex(
    (line) => line.trimEnd() === `    name: ${AUDIT_JOB}`,
  );
  const jobAt = lines
    .slice(0, Math.max(nameAt, 0))
    .findLastIndex((line) => indentOf(line) === 2);
  if (jobAt === -1) return [`no job named "${AUDIT_JOB}"`];

  const job = blockUnder(lines, jobAt);
  const problems = [
    ...lines.filter((line) => indentOf(line) === 0),
    ...job.filter((line) => indentOf(line) === 4),
  ]
    .map((line) => line.trim())
    .filter((line) => LETS_FAILURE_PASS.test(line))
    .map((line) => `can let a failed audit pass: ${line}`);

  for (const { name, command } of AUDIT_STEPS) {
    const at = job.findIndex((line) => line.trim() === `- name: ${name}`);
    if (at === -1) {
      problems.push(`no step "${name}"`);
      continue;
    }
    const body = blockUnder(job, at).map((line) => line.trim());
    if (body.length !== 1 || body[0] !== `run: ${command}`) {
      problems.push(`step "${name}" must hold only: run: ${command}`);
    }
  }
  return problems;
}
