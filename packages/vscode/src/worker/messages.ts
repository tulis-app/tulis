// The messages between the extension and its worker, and the checks made on
// each one as it arrives. Nothing is imported here, because the file VS Code
// loads first uses it too.

/** Handed to the worker when it starts. */
export interface WorkerSetup {
  readonly gitPath: string | undefined;
}

export interface IndexRequest {
  readonly kind: "index";
  readonly id: number;
  readonly folder: string;
}
export type EngineRequest = IndexRequest;

export type FolderProblem =
  "not-a-repo" | "no-git" | "no-prod-branch" | "team-file" | "other";

export type IndexOutcome =
  | { readonly kind: "indexed"; readonly docs: number; readonly ms: number }
  | {
      readonly kind: "failed";
      readonly problem: FolderProblem;
      readonly errorName: string | undefined;
    };

export interface IndexReply {
  readonly kind: "index-reply";
  readonly id: number;
  readonly outcome: IndexOutcome;
}
export type EngineReply = IndexReply;

const MAX_PATH_LENGTH = 32_768;
// A class name only, so that no text from a repo can travel in it.
const ERROR_NAME = /^[A-Za-z]{1,64}$/;

function isCount(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

function isPath(value: unknown): value is string {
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

function isProblem(value: unknown): value is FolderProblem {
  return (
    value === "not-a-repo" ||
    value === "no-git" ||
    value === "no-prod-branch" ||
    value === "team-file" ||
    value === "other"
  );
}

export function parseSetup(value: unknown): WorkerSetup | undefined {
  if (typeof value !== "object" || value === null || !("gitPath" in value)) {
    return undefined;
  }
  const { gitPath } = value;
  if (gitPath !== undefined && !isPath(gitPath)) {
    return undefined;
  }
  return { gitPath };
}

export function parseRequest(value: unknown): EngineRequest | undefined {
  if (
    typeof value !== "object" ||
    value === null ||
    !("kind" in value) ||
    !("id" in value) ||
    !("folder" in value)
  ) {
    return undefined;
  }
  const { kind, id, folder } = value;
  if (kind !== "index" || !isCount(id) || !isPath(folder)) {
    return undefined;
  }
  return { kind, id, folder };
}

function parseIndexed(value: object): IndexOutcome | undefined {
  if (!("docs" in value) || !("ms" in value)) {
    return undefined;
  }
  const { docs, ms } = value;
  if (!isCount(docs) || typeof ms !== "number") {
    return undefined;
  }
  if (!Number.isFinite(ms) || ms < 0) {
    return undefined;
  }
  return { kind: "indexed", docs, ms };
}

function parseFailed(value: object): IndexOutcome | undefined {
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

function parseOutcome(value: unknown): IndexOutcome | undefined {
  if (typeof value !== "object" || value === null || !("kind" in value)) {
    return undefined;
  }
  if (value.kind === "indexed") {
    return parseIndexed(value);
  }
  return value.kind === "failed" ? parseFailed(value) : undefined;
}

export function parseReply(value: unknown): EngineReply | undefined {
  if (
    typeof value !== "object" ||
    value === null ||
    !("kind" in value) ||
    !("id" in value) ||
    !("outcome" in value)
  ) {
    return undefined;
  }
  const { kind, id } = value;
  const outcome = parseOutcome(value.outcome);
  if (kind !== "index-reply" || !isCount(id) || outcome === undefined) {
    return undefined;
  }
  return { kind, id, outcome };
}
