// The small checks that every message between the extension and its worker is
// built from. Nothing is imported here, because the file VS Code loads first
// uses it too.

export type FolderProblem =
  "not-a-repo" | "no-git" | "no-prod-branch" | "team-file" | "other";

/** Work that could not be done in a folder. */
export interface Failed {
  readonly kind: "failed";
  readonly problem: FolderProblem;
  readonly errorName: string | undefined;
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

function isProblem(value: unknown): value is FolderProblem {
  return (
    value === "not-a-repo" ||
    value === "no-git" ||
    value === "no-prod-branch" ||
    value === "team-file" ||
    value === "other"
  );
}

export function parseFailed(value: object): Failed | undefined {
  if (!("problem" in value) || !("errorName" in value)) {
    return undefined;
  }
  const { problem, errorName } = value;
  if (!isProblem(problem)) {
    return undefined;
  }
  if (errorName === undefined) {
    return { kind: "failed", problem, errorName };
  }
  if (problem !== "other" || !isErrorName(errorName)) {
    return undefined;
  }
  return { kind: "failed", problem, errorName };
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
