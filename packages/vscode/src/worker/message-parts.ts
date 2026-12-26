// The small checks that every message between the extension and its worker is
// built from. Nothing is imported here, because the file VS Code loads first
// uses it too.

export type FolderProblem =
  | "not-a-repo"
  | "folder-gone"
  | "no-git"
  | "no-prod-branch"
  | "no-branches"
  | "team-file"
  | "other";

/** The team files a problem can be in. */
export type TeamFileName = ".tulis/config.yaml" | ".tulis/variants.yaml";

/** Work that could not be done in a folder. */
export interface Failed {
  readonly kind: "failed";
  readonly problem: FolderProblem;
  readonly errorName: string | undefined;
  /** The branch that was looked for; only with "no-prod-branch". */
  readonly branch?: string;
  /** The team file that needs fixing; only with "team-file". */
  readonly file?: TeamFileName;
  /** Where that file is on disk; only with a file. */
  readonly path?: string;
  /** Where in that file, counting from 1; only with a file. */
  readonly line?: number;
}

/** The longest text that is shown: a name, a value, a title. */
export const MAX_SHOWN_LENGTH = 1_000;

const MAX_PATH_LENGTH = 32_768;
// A class name only, so that no text from a repo can travel in it.
const ERROR_NAME = /^[A-Za-z]{1,64}$/;

export function isCount(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

/** True for text that can be a path in a message. */
export function isPath(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.length > 0 &&
    value.length <= MAX_PATH_LENGTH &&
    !value.includes("\0")
  );
}

/** True for a plain class name, the only text about an error a reply may hold. */
export function isErrorName(value: unknown): value is string {
  return typeof value === "string" && ERROR_NAME.test(value);
}

export function isShown(value: unknown): value is string {
  return typeof value === "string" && value.length <= MAX_SHOWN_LENGTH;
}

const MAX_BRANCH_LENGTH = 255;
const NOT_IN_A_BRANCH = " ~^:?*[\\";

/**
 * True for text that can be a branch name in a message. It accepts every name
 * the engine accepts, and nothing with a space, a control character or a
 * character that could turn it into a link.
 */
export function isBranch(value: unknown): value is string {
  if (
    typeof value !== "string" ||
    value.length < 1 ||
    value.length > MAX_BRANCH_LENGTH
  ) {
    return false;
  }
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (
      code < 0x20 ||
      code === 0x7f ||
      NOT_IN_A_BRANCH.includes(value.charAt(i))
    ) {
      return false;
    }
  }
  return true;
}

export function isTeamFileName(value: unknown): value is TeamFileName {
  return value === ".tulis/config.yaml" || value === ".tulis/variants.yaml";
}

const ABSOLUTE_START = /^(?:[/\\]|[A-Za-z]:[/\\])/;

/** True for an absolute path of this team file. */
export function isTeamPath(
  value: unknown,
  file: TeamFileName,
): value is string {
  if (!isPath(value) || !ABSOLUTE_START.test(value)) {
    return false;
  }
  const [folder, name] = value.split(/[/\\]/).slice(-2);
  return `${folder ?? ""}/${name ?? ""}` === file;
}

// A SHA-1 or SHA-256 object ID, so that nothing else can reach git.
const BLOB_ID = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;

export function isBlobId(value: unknown): value is string {
  return typeof value === "string" && BLOB_ID.test(value);
}

/** True for a line number as a writer counts it. */
export function isLine(value: unknown): value is number {
  return isCount(value) && value > 0;
}

function isProblem(value: unknown): value is FolderProblem {
  return (
    value === "not-a-repo" ||
    value === "folder-gone" ||
    value === "no-branches" ||
    value === "no-git" ||
    value === "no-prod-branch" ||
    value === "team-file" ||
    value === "other"
  );
}

/** The facts that only some problems have; undefined when one is misplaced or bad. */
function parseFacts(
  value: object,
  problem: FolderProblem,
): Pick<Failed, "branch" | "file" | "path" | "line"> | undefined {
  const branch = "branch" in value ? value.branch : undefined;
  const file = "file" in value ? value.file : undefined;
  const line = "line" in value ? value.line : undefined;
  const path = "path" in value ? value.path : undefined;
  if (
    branch !== undefined &&
    (problem !== "no-prod-branch" || !isBranch(branch))
  ) {
    return undefined;
  }
  if (
    file !== undefined &&
    (problem !== "team-file" || !isTeamFileName(file))
  ) {
    return undefined;
  }
  if (line !== undefined && (file === undefined || !isLine(line))) {
    return undefined;
  }
  if (path !== undefined && (file === undefined || !isTeamPath(path, file))) {
    return undefined;
  }
  return {
    ...(branch === undefined ? {} : { branch }),
    ...(file === undefined ? {} : { file }),
    ...(path === undefined ? {} : { path }),
    ...(line === undefined ? {} : { line }),
  };
}

export function parseFailed(value: object): Failed | undefined {
  if (!("problem" in value) || !("errorName" in value)) {
    return undefined;
  }
  const { problem, errorName } = value;
  if (!isProblem(problem)) {
    return undefined;
  }
  const facts = parseFacts(value, problem);
  if (facts === undefined) {
    return undefined;
  }
  if (errorName === undefined) {
    return { kind: "failed", problem, errorName, ...facts };
  }
  if (problem !== "other" || !isErrorName(errorName)) {
    return undefined;
  }
  return { kind: "failed", problem, errorName, ...facts };
}

/** Undefined when the list is too long or any item of it is bad. */
export function parseList<T>(
  values: unknown,
  most: number,
  parse: (value: unknown) => T | undefined,
): T[] | undefined {
  if (!Array.isArray(values) || values.length > most) {
    return undefined;
  }
  const items: T[] = [];
  for (const value of values as readonly unknown[]) {
    const item = parse(value);
    if (item === undefined) {
      return undefined;
    }
    items.push(item);
  }
  return items;
}
