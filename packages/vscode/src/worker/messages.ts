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

export type FolderProblem =
  "not-a-repo" | "no-git" | "no-prod-branch" | "team-file" | "other";

export type IndexOutcome =
  | { readonly kind: "indexed"; readonly docs: number; readonly ms: number }
  | {
      readonly kind: "failed";
      readonly problem: FolderProblem;
      readonly errorName: string | undefined;
    };

type Failed = Extract<IndexOutcome, { kind: "failed" }>;

export interface IndexReply {
  readonly kind: "index-reply";
  readonly id: number;
  readonly outcome: IndexOutcome;
}

/** Asks for the text in the editor to be checked, saved or not. */
export interface CheckRequest {
  readonly kind: "check";
  readonly id: number;
  /** The open folder that holds the page; both paths are absolute. */
  readonly folder: string;
  readonly file: string;
  readonly text: string;
}

/** A place in the page as VS Code counts it: both numbers start at 0. */
export interface PagePlace {
  readonly line: number;
  readonly character: number;
}

export interface PageFlag {
  readonly level: "strong" | "hint";
  readonly start: PagePlace;
  readonly end: PagePlace;
}

/** Why a page was not checked. Holds no text from the page or the repo. */
export type NotCheckedReason =
  | { readonly kind: "not-markdown" }
  | { readonly kind: "not-in-docs-set" }
  | {
      readonly kind: "too-large";
      readonly size: number;
      readonly limit: number;
    }
  | { readonly kind: "non-english" }
  | { readonly kind: "invalid-mdx"; readonly line: number | undefined }
  | { readonly kind: "too-deep" }
  | { readonly kind: "unreadable" }
  | { readonly kind: "time-limit" }
  /** The page is no longer on disk. */
  | { readonly kind: "missing" }
  | { readonly kind: "link" }
  | { readonly kind: "outside-repo" }
  | { readonly kind: "bad-name" };

export type CheckOutcome =
  | {
      readonly kind: "checked";
      /** The lines that were looked at. */
      readonly lines: "changed" | "all";
      /** In page order. */
      readonly flags: readonly PageFlag[];
    }
  | { readonly kind: "not-checked"; readonly reason: NotCheckedReason }
  | Failed;

export interface CheckReply {
  readonly kind: "check-reply";
  readonly id: number;
  readonly outcome: CheckOutcome;
}

export type EngineRequest = IndexRequest | CheckRequest;
export type EngineReply = IndexReply | CheckReply;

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

function parseCheckRequest(
  value: object,
  id: number,
  folder: string,
): CheckRequest | undefined {
  if (!("file" in value) || !("text" in value)) {
    return undefined;
  }
  const { file, text } = value;
  // The text has no limit here: the worker answers for a page that is too big.
  if (!isPath(file) || typeof text !== "string") {
    return undefined;
  }
  return { kind: "check", id, folder, file, text };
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
  if (!isCount(id) || !isPath(folder)) {
    return undefined;
  }
  if (kind === "index") {
    return { kind, id, folder };
  }
  return kind === "check" ? parseCheckRequest(value, id, folder) : undefined;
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

function parseFailed(value: object): Failed | undefined {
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

function parseIndexOutcome(value: unknown): IndexOutcome | undefined {
  if (typeof value !== "object" || value === null || !("kind" in value)) {
    return undefined;
  }
  if (value.kind === "indexed") {
    return parseIndexed(value);
  }
  return value.kind === "failed" ? parseFailed(value) : undefined;
}

function parsePlace(value: unknown): PagePlace | undefined {
  if (
    typeof value !== "object" ||
    value === null ||
    !("line" in value) ||
    !("character" in value)
  ) {
    return undefined;
  }
  const { line, character } = value;
  if (!isCount(line) || !isCount(character)) {
    return undefined;
  }
  return { line, character };
}

function parseFlag(value: unknown): PageFlag | undefined {
  if (
    typeof value !== "object" ||
    value === null ||
    !("level" in value) ||
    !("start" in value) ||
    !("end" in value)
  ) {
    return undefined;
  }
  const { level } = value;
  const start = parsePlace(value.start);
  const end = parsePlace(value.end);
  if (level !== "strong" && level !== "hint") {
    return undefined;
  }
  if (start === undefined || end === undefined) {
    return undefined;
  }
  // An empty flag can't be shown, so the end has to come after the start.
  const after =
    end.line > start.line ||
    (end.line === start.line && end.character > start.character);
  return after ? { level, start, end } : undefined;
}

// One pass: a page can have tens of thousands of flags.
function parseFlags(values: readonly unknown[]): PageFlag[] | undefined {
  const flags: PageFlag[] = [];
  for (const value of values) {
    const flag = parseFlag(value);
    if (flag === undefined) {
      return undefined;
    }
    flags.push(flag);
  }
  return flags;
}

function parseChecked(value: object): CheckOutcome | undefined {
  if (!("lines" in value) || !("flags" in value)) {
    return undefined;
  }
  const { lines } = value;
  if (lines !== "changed" && lines !== "all") {
    return undefined;
  }
  if (!Array.isArray(value.flags)) {
    return undefined;
  }
  const flags = parseFlags(value.flags);
  return flags === undefined ? undefined : { kind: "checked", lines, flags };
}

function parseTooLarge(value: object): NotCheckedReason | undefined {
  if (!("size" in value) || !("limit" in value)) {
    return undefined;
  }
  const { size, limit } = value;
  if (!isCount(size) || !isCount(limit)) {
    return undefined;
  }
  return { kind: "too-large", size, limit };
}

function parseInvalidMdx(value: object): NotCheckedReason | undefined {
  if (!("line" in value)) {
    return undefined;
  }
  const { line } = value;
  if (line !== undefined && (!isCount(line) || line === 0)) {
    return undefined;
  }
  return { kind: "invalid-mdx", line };
}

function parseReason(value: unknown): NotCheckedReason | undefined {
  if (typeof value !== "object" || value === null || !("kind" in value)) {
    return undefined;
  }
  const { kind } = value;
  switch (kind) {
    case "too-large":
      return parseTooLarge(value);
    case "invalid-mdx":
      return parseInvalidMdx(value);
    case "not-markdown":
    case "not-in-docs-set":
    case "non-english":
    case "too-deep":
    case "unreadable":
    case "time-limit":
    case "missing":
    case "link":
    case "outside-repo":
    case "bad-name":
      return { kind };
    default:
      return undefined;
  }
}

function parseNotChecked(value: object): CheckOutcome | undefined {
  if (!("reason" in value)) {
    return undefined;
  }
  const reason = parseReason(value.reason);
  return reason === undefined ? undefined : { kind: "not-checked", reason };
}

function parseCheckOutcome(value: unknown): CheckOutcome | undefined {
  if (typeof value !== "object" || value === null || !("kind" in value)) {
    return undefined;
  }
  switch (value.kind) {
    case "checked":
      return parseChecked(value);
    case "not-checked":
      return parseNotChecked(value);
    case "failed":
      return parseFailed(value);
    default:
      return undefined;
  }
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
  if (!isCount(id)) {
    return undefined;
  }
  if (kind === "index-reply") {
    const outcome = parseIndexOutcome(value.outcome);
    return outcome === undefined ? undefined : { kind, id, outcome };
  }
  if (kind === "check-reply") {
    const outcome = parseCheckOutcome(value.outcome);
    return outcome === undefined ? undefined : { kind, id, outcome };
  }
  return undefined;
}
