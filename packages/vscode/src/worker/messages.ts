// The messages between the extension and its worker, and the checks made on
// each one as it arrives. Only other message files are imported here, because
// the file VS Code loads first uses it too.
import {
  parseCountRequest,
  type CountReply,
  type CountRequest,
} from "./count-messages.js";
import {
  isBlobId,
  isCount,
  isPath,
  isShown,
  isTeamPath,
  parseFailed,
  parseList,
  type Failed,
} from "./message-parts.js";
import {
  parseReportOutcome,
  type ReportReply,
  type ReportRequest,
} from "./report-messages.js";
import {
  isCheck,
  isId,
  parseTeamReply,
  parseTeamRequest,
  type TeamReply,
  type TeamRequest,
} from "./team-messages.js";

export { isErrorName, isPath, MAX_SHOWN_LENGTH } from "./message-parts.js";
export type { Failed, FolderProblem } from "./message-parts.js";

/** Handed to the worker when it starts. */
export interface WorkerSetup {
  readonly gitPath: string | undefined;
}

export interface IndexRequest {
  readonly kind: "index";
  readonly id: number;
  readonly folder: string;
}

export type IndexOutcome =
  | {
      readonly kind: "indexed";
      readonly docs: number;
      /** How many conventions the docs have; 0 when that isn't known. */
      readonly conventions: number;
      readonly ms: number;
      /** Set when the docs are too few to learn from. */
      readonly tooFewDocs:
        { readonly found: number; readonly needed: number } | undefined;
      /** True when the clone is shallow, so doc ages are not used. */
      readonly shallow: boolean;
    }
  | Failed;

export interface IndexReply {
  readonly kind: "index-reply";
  readonly id: number;
  readonly outcome: IndexOutcome;
}

/** How far an indexing has got. The request stays open. */
export interface IndexProgress {
  readonly kind: "index-progress";
  readonly id: number;
  /** Docs read so far, never more than the total. */
  readonly done: number;
  readonly total: number;
}

/** Asks for the text in the editor to be checked, saved or not. */
export interface CheckRequest {
  readonly kind: "check";
  readonly id: number;
  /** The open folder that holds the page; both paths are absolute. */
  readonly folder: string;
  readonly file: string;
  readonly text: string;
  /** False for a check Tulis started by itself, which the local stats leave out. */
  readonly count: boolean;
  /** True to flag the whole page, not only the changed lines. */
  readonly whole: boolean;
}

/** A place in the page as VS Code counts it: both numbers start at 0. */
export interface PagePlace {
  readonly line: number;
  readonly character: number;
}

/** What a flag says, ready to show. All of it can hold words from the page or the repo. */
export interface FlagDetails {
  /** The check's plain name. */
  readonly name: string;
  readonly youWrote: string;
  readonly target: {
    readonly kind: "house-style" | "suggestion";
    readonly text: string;
  };
  /** Undefined when the team chose the house style, so no count decides it. */
  readonly usedIn: string | undefined;
}

/** One replacement in the page. */
export interface PageEdit {
  readonly start: PagePlace;
  /** Equal to the start when text is only added. */
  readonly end: PagePlace;
  /** What stood there when the page was checked. */
  readonly before: string;
  readonly after: string;
}

export type FlagFix =
  | {
      readonly kind: "edits";
      /** What the lightbulb shows. */
      readonly title: string;
      /** In page order; at least one, and they never overlap. */
      readonly edits: readonly PageEdit[];
      /**
       * The order in which fixes are picked when they can't all go in: 1 a
       * sentence rewrite, 2 a word with a suggestion, 3 any other.
       */
      readonly order: 1 | 2 | 3;
      /**
       * The check the fix is counted for in the local stats, also for a team's
       * chosen term. Undefined when its ID is not one the messages accept.
       */
      readonly check: string | undefined;
    }
  /** Tulis has no safe fix for this flag. */
  | { readonly kind: "none" }
  /** There was a fix, but the writer has since typed where it goes. */
  | { readonly kind: "outdated" };

/** What to look for when finding examples of a flag's house style. */
export type EvidenceSubject =
  | {
      readonly kind: "value";
      readonly dimension: string;
      readonly value: string;
      /** Undefined when the docs of every type count. */
      readonly docType: string | undefined;
    }
  /** A common sentence pattern. */
  | { readonly kind: "template"; readonly hash: string };

/** How many docs write it one way. */
export interface ValueCount {
  /** Ready to show, and can hold words from the page or the repo. */
  readonly text: string;
  readonly docs: number;
}

/** What a flag's evidence starts from. */
export interface FlagEvidence {
  readonly subject: EvidenceSubject;
  /** The house style first, then what the writer wrote. Empty for a sentence pattern. */
  readonly counts: readonly ValueCount[];
}

export interface PageFlag {
  readonly level: "strong" | "hint";
  readonly start: PagePlace;
  readonly end: PagePlace;
  readonly details: FlagDetails;
  readonly fix: FlagFix;
  /** Undefined when it is too long to send. */
  readonly evidence: FlagEvidence | undefined;
  /**
   * The ID of the check to dismiss, shared by every flag of this kind.
   * Undefined when the team chose the term, which no dismissal changes.
   */
  readonly dismiss: string | undefined;
  /**
   * The ID of the word group a term can be chosen for. Undefined for any
   * other flag.
   */
  readonly term: string | undefined;
}

/** Asks for examples of one flag's house style. */
export interface EvidenceRequest {
  readonly kind: "evidence";
  readonly id: number;
  /** The open folder that holds the page; both paths are absolute. */
  readonly folder: string;
  readonly file: string;
  readonly subject: EvidenceSubject;
}

/** One place in the docs on the main branch that follows the house style. */
export interface EvidenceExample {
  /** From the repo's root, with forward slashes. Never shown as it is. */
  readonly file: string;
  /** The git ID of the doc's text on the main branch. */
  readonly blob: string;
  /** Counts from 0. */
  readonly line: number;
  /** The file's name, its folder ("" for the root) and the line's text, ready to show. */
  readonly name: string;
  readonly folder: string;
  readonly text: string;
}

export type EvidenceOutcome =
  | {
      readonly kind: "found";
      /** At most MAX_EXAMPLES, and none when there is nothing to show. */
      readonly examples: readonly EvidenceExample[];
    }
  | Failed;

export interface EvidenceReply {
  readonly kind: "evidence-reply";
  readonly id: number;
  readonly outcome: EvidenceOutcome;
}

/** Asks for the doc an example is from. */
export interface ExampleRequest {
  readonly kind: "example";
  readonly id: number;
  readonly folder: string;
  readonly file: string;
  readonly blob: string;
}

export type ExampleOutcome =
  | {
      readonly kind: "read";
      /** The doc's text on the main branch. */
      readonly text: string;
      /**
       * The absolute path of the writer's own copy, proven to be a file inside
       * the repo with no links on the way; undefined when there is none.
       */
      readonly ownCopy: string | undefined;
    }
  /** The main branch's text can't be read. */
  | { readonly kind: "unavailable" }
  | Failed;

export interface ExampleReply {
  readonly kind: "example-reply";
  readonly id: number;
  readonly outcome: ExampleOutcome;
}

/** Why a page was not checked. Holds no text from the page or the repo. */
export type NotCheckedReason =
  | { readonly kind: "not-markdown" }
  | {
      readonly kind: "not-in-docs-set";
      /** Where .tulis/config.yaml is; undefined when there is none. */
      readonly settings: string | undefined;
    }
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
      /**
       * Smaller warnings about the page and the team files, one safe line
       * each, ready to show. They can hold words from the page or the repo.
       */
      readonly notes: readonly string[];
    }
  | { readonly kind: "not-checked"; readonly reason: NotCheckedReason }
  | Failed;

export interface CheckReply {
  readonly kind: "check-reply";
  readonly id: number;
  readonly outcome: CheckOutcome;
}

/** Asks for the folder's saved cache to be deleted. */
export interface ClearRequest {
  readonly kind: "clear";
  readonly id: number;
  readonly folder: string;
}

export type ClearOutcome =
  /** `had` is false when there was no cache to delete. */
  { readonly kind: "cleared"; readonly had: boolean } | Failed;

export interface ClearReply {
  readonly kind: "clear-reply";
  readonly id: number;
  readonly outcome: ClearOutcome;
}

export type EngineRequest =
  | ReportRequest
  | ClearRequest
  | IndexRequest
  | CheckRequest
  | EvidenceRequest
  | ExampleRequest
  | CountRequest
  | TeamRequest;
export type EngineReply =
  | ReportReply
  | ClearReply
  | IndexReply
  | IndexProgress
  | CheckReply
  | EvidenceReply
  | ExampleReply
  | CountReply
  | TeamReply;

/** The longest text an edit may take out of the page, or put into it. */
export const MAX_EDIT_LENGTH = 20_000;
/** The most edits one fix may have. */
export const MAX_EDITS = 5_000;
/** The most examples one flag has. */
export const MAX_EXAMPLES = 5;
/** The most notes one checked page has. */
export const MAX_NOTES = 20;
/** The most counts one flag has. */
export const MAX_COUNTS = 5;

const MAX_SUBJECT_LENGTH = 1_000;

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

function isSubjectPart(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.length > 0 &&
    value.length <= MAX_SUBJECT_LENGTH
  );
}

function parseSubject(value: unknown): EvidenceSubject | undefined {
  if (typeof value !== "object" || value === null || !("kind" in value)) {
    return undefined;
  }
  const { kind } = value;
  if (kind === "template") {
    if (!("hash" in value) || !isSubjectPart(value.hash)) {
      return undefined;
    }
    return { kind, hash: value.hash };
  }
  if (
    kind !== "value" ||
    !("dimension" in value) ||
    !("value" in value) ||
    !("docType" in value)
  ) {
    return undefined;
  }
  const { dimension, value: houseStyle, docType } = value;
  if (!isSubjectPart(dimension) || !isSubjectPart(houseStyle)) {
    return undefined;
  }
  if (docType !== undefined && !isSubjectPart(docType)) {
    return undefined;
  }
  return { kind, dimension, value: houseStyle, docType };
}

function parseEvidenceRequest(
  value: object,
  id: number,
  folder: string,
): EvidenceRequest | undefined {
  if (!("file" in value) || !("subject" in value)) {
    return undefined;
  }
  const { file } = value;
  const subject = parseSubject(value.subject);
  if (!isPath(file) || subject === undefined) {
    return undefined;
  }
  return { kind: "evidence", id, folder, file, subject };
}

function parseExampleRequest(
  value: object,
  id: number,
  folder: string,
): ExampleRequest | undefined {
  if (!("file" in value) || !("blob" in value)) {
    return undefined;
  }
  const { file, blob } = value;
  if (!isPath(file) || !isBlobId(blob)) {
    return undefined;
  }
  return { kind: "example", id, folder, file, blob };
}

function parseCheckRequest(
  value: object,
  id: number,
  folder: string,
): CheckRequest | undefined {
  if (
    !("file" in value) ||
    !("text" in value) ||
    !("count" in value) ||
    !("whole" in value)
  ) {
    return undefined;
  }
  const { file, text, count, whole } = value;
  // The text has no limit here: the worker answers for a page that is too big.
  if (!isPath(file) || typeof text !== "string") {
    return undefined;
  }
  if (typeof count !== "boolean" || typeof whole !== "boolean") {
    return undefined;
  }
  return { kind: "check", id, folder, file, text, count, whole };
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
  if (kind === "index" || kind === "clear" || kind === "report") {
    return { kind, id, folder };
  }
  switch (kind) {
    case "check":
      return parseCheckRequest(value, id, folder);
    case "evidence":
      return parseEvidenceRequest(value, id, folder);
    case "example":
      return parseExampleRequest(value, id, folder);
    case "count":
      return parseCountRequest(value, id, folder);
    default:
      return parseTeamRequest(value);
  }
}

type TooFewDocs = Extract<IndexOutcome, { kind: "indexed" }>["tooFewDocs"];

function parseTooFewDocs(value: unknown): TooFewDocs {
  if (
    typeof value !== "object" ||
    value === null ||
    !("found" in value) ||
    !("needed" in value)
  ) {
    return undefined;
  }
  const { found, needed } = value;
  return isCount(found) && isCount(needed) && found < needed
    ? { found, needed }
    : undefined;
}

function parseIndexed(value: object): IndexOutcome | undefined {
  if (
    !("docs" in value) ||
    !("conventions" in value) ||
    !("ms" in value) ||
    !("tooFewDocs" in value) ||
    !("shallow" in value)
  ) {
    return undefined;
  }
  const { shallow } = value;
  const tooFewDocs = parseTooFewDocs(value.tooFewDocs);
  if (value.tooFewDocs !== undefined && tooFewDocs === undefined) {
    return undefined;
  }
  if (typeof shallow !== "boolean") {
    return undefined;
  }
  const { docs, conventions, ms } = value;
  if (!isCount(docs) || !isCount(conventions) || typeof ms !== "number") {
    return undefined;
  }
  if (!Number.isFinite(ms) || ms < 0) {
    return undefined;
  }
  return { kind: "indexed", docs, conventions, ms, tooFewDocs, shallow };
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

function isEditText(value: unknown): value is string {
  return typeof value === "string" && value.length <= MAX_EDIT_LENGTH;
}

function parseTarget(value: unknown): FlagDetails["target"] | undefined {
  if (
    typeof value !== "object" ||
    value === null ||
    !("kind" in value) ||
    !("text" in value)
  ) {
    return undefined;
  }
  const { kind, text } = value;
  if (kind !== "house-style" && kind !== "suggestion") {
    return undefined;
  }
  return isShown(text) ? { kind, text } : undefined;
}

function parseDetails(value: unknown): FlagDetails | undefined {
  if (
    typeof value !== "object" ||
    value === null ||
    !("name" in value) ||
    !("youWrote" in value) ||
    !("target" in value) ||
    !("usedIn" in value)
  ) {
    return undefined;
  }
  const { name, youWrote, usedIn } = value;
  const target = parseTarget(value.target);
  if (!isShown(name) || !isShown(youWrote) || target === undefined) {
    return undefined;
  }
  if (usedIn !== undefined && !isShown(usedIn)) {
    return undefined;
  }
  return { name, youWrote, target, usedIn };
}

/** True when `a` comes before `b` in the page. */
function isBefore(a: PagePlace, b: PagePlace): boolean {
  return a.line < b.line || (a.line === b.line && a.character < b.character);
}

function parseEdit(value: unknown): PageEdit | undefined {
  if (
    typeof value !== "object" ||
    value === null ||
    !("start" in value) ||
    !("end" in value) ||
    !("before" in value) ||
    !("after" in value)
  ) {
    return undefined;
  }
  const { before, after } = value;
  const start = parsePlace(value.start);
  const end = parsePlace(value.end);
  if (start === undefined || end === undefined || isBefore(end, start)) {
    return undefined;
  }
  // An edit that changes nothing is a fault of whoever made it.
  if (!isEditText(before) || !isEditText(after) || before === after) {
    return undefined;
  }
  return { start, end, before, after };
}

/** In page order, and none reaches into the next one. */
function parseEdits(values: unknown): PageEdit[] | undefined {
  if (
    !Array.isArray(values) ||
    values.length === 0 ||
    values.length > MAX_EDITS
  ) {
    return undefined;
  }
  const edits: PageEdit[] = [];
  for (const value of values as readonly unknown[]) {
    const edit = parseEdit(value);
    const previous = edits.at(-1);
    if (
      edit === undefined ||
      (previous !== undefined && isBefore(edit.start, previous.end))
    ) {
      return undefined;
    }
    edits.push(edit);
  }
  return edits;
}

function parseFix(value: unknown): FlagFix | undefined {
  if (typeof value !== "object" || value === null || !("kind" in value)) {
    return undefined;
  }
  const { kind } = value;
  // "outdated" is refused: only the editor sets it, after the writer typed.
  if (kind === "none") {
    return { kind };
  }
  if (
    kind !== "edits" ||
    !("title" in value) ||
    !("edits" in value) ||
    !("order" in value) ||
    !("check" in value)
  ) {
    return undefined;
  }
  const { title, order, check } = value;
  const edits = parseEdits(value.edits);
  if (order !== 1 && order !== 2 && order !== 3) {
    return undefined;
  }
  if (check !== undefined && !isCheck(check)) {
    return undefined;
  }
  return isShown(title) && edits !== undefined
    ? { kind, title, edits, order, check }
    : undefined;
}

function parseValueCount(value: unknown): ValueCount | undefined {
  if (
    typeof value !== "object" ||
    value === null ||
    !("text" in value) ||
    !("docs" in value)
  ) {
    return undefined;
  }
  const { text, docs } = value;
  return isShown(text) && isCount(docs) ? { text, docs } : undefined;
}

/** A fresh copy of a flag's evidence; undefined when a part breaks a limit. */
export function parseEvidence(value: unknown): FlagEvidence | undefined {
  if (
    typeof value !== "object" ||
    value === null ||
    !("subject" in value) ||
    !("counts" in value)
  ) {
    return undefined;
  }
  const subject = parseSubject(value.subject);
  const counts = parseList(value.counts, MAX_COUNTS, parseValueCount);
  return subject === undefined || counts === undefined
    ? undefined
    : { subject, counts };
}

function parseFlag(value: unknown): PageFlag | undefined {
  if (
    typeof value !== "object" ||
    value === null ||
    !("level" in value) ||
    !("start" in value) ||
    !("end" in value) ||
    !("details" in value) ||
    !("fix" in value) ||
    !("evidence" in value)
  ) {
    return undefined;
  }
  const { level } = value;
  const details = parseDetails(value.details);
  const fix = parseFix(value.fix);
  const start = parsePlace(value.start);
  const end = parsePlace(value.end);
  if (level !== "strong" && level !== "hint") {
    return undefined;
  }
  if (start === undefined || end === undefined) {
    return undefined;
  }
  if (details === undefined || fix === undefined) {
    return undefined;
  }
  const evidence = parseEvidence(value.evidence);
  if (value.evidence !== undefined && evidence === undefined) {
    return undefined;
  }
  const dismiss = "dismiss" in value ? value.dismiss : undefined;
  if (dismiss !== undefined && !isCheck(dismiss)) {
    return undefined;
  }
  const term = "term" in value ? value.term : undefined;
  if (term !== undefined && !isId(term)) {
    return undefined;
  }
  // An empty flag can't be shown, so the end has to come after the start.
  return isBefore(start, end)
    ? { level, start, end, details, fix, evidence, dismiss, term }
    : undefined;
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

function parseNote(value: unknown): string | undefined {
  return isShown(value) ? value : undefined;
}

function parseChecked(value: object): CheckOutcome | undefined {
  if (!("lines" in value) || !("flags" in value) || !("notes" in value)) {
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
  const notes = parseList(value.notes, MAX_NOTES, parseNote);
  return flags === undefined || notes === undefined
    ? undefined
    : { kind: "checked", lines, flags, notes };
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

function parseOutside(value: object): NotCheckedReason | undefined {
  if (!("settings" in value)) {
    return undefined;
  }
  const { settings } = value;
  if (settings !== undefined && !isTeamPath(settings, ".tulis/config.yaml")) {
    return undefined;
  }
  return { kind: "not-in-docs-set", settings };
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
    case "not-in-docs-set":
      return parseOutside(value);
    case "not-markdown":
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

/** A fresh copy of one example; undefined when a part breaks a limit. */
export function parseExample(value: unknown): EvidenceExample | undefined {
  if (
    typeof value !== "object" ||
    value === null ||
    !("file" in value) ||
    !("blob" in value) ||
    !("line" in value) ||
    !("name" in value) ||
    !("folder" in value) ||
    !("text" in value)
  ) {
    return undefined;
  }
  const { file, blob, line, name, folder, text } = value;
  if (!isPath(file) || !isBlobId(blob) || !isCount(line)) {
    return undefined;
  }
  if (!isShown(name) || !isShown(folder) || !isShown(text)) {
    return undefined;
  }
  return { file, blob, line, name, folder, text };
}

function parseEvidenceOutcome(value: unknown): EvidenceOutcome | undefined {
  if (typeof value !== "object" || value === null || !("kind" in value)) {
    return undefined;
  }
  if (value.kind === "failed") {
    return parseFailed(value);
  }
  if (value.kind !== "found" || !("examples" in value)) {
    return undefined;
  }
  const examples = parseList(value.examples, MAX_EXAMPLES, parseExample);
  return examples === undefined ? undefined : { kind: "found", examples };
}

function parseRead(value: object): ExampleOutcome | undefined {
  if (!("text" in value) || !("ownCopy" in value)) {
    return undefined;
  }
  const { text, ownCopy } = value;
  // As with a page's text, the engine caps it, so there is no limit here.
  if (typeof text !== "string") {
    return undefined;
  }
  if (ownCopy !== undefined && !isPath(ownCopy)) {
    return undefined;
  }
  return { kind: "read", text, ownCopy };
}

function parseExampleOutcome(value: unknown): ExampleOutcome | undefined {
  if (typeof value !== "object" || value === null || !("kind" in value)) {
    return undefined;
  }
  switch (value.kind) {
    case "read":
      return parseRead(value);
    case "unavailable":
      return { kind: "unavailable" };
    case "failed":
      return parseFailed(value);
    default:
      return undefined;
  }
}

function parseProgress(value: object, id: number): IndexProgress | undefined {
  if (!("done" in value) || !("total" in value)) {
    return undefined;
  }
  const { done, total } = value;
  if (!isCount(done) || !isCount(total) || done > total) {
    return undefined;
  }
  return { kind: "index-progress", id, done, total };
}

function parseClearOutcome(value: unknown): ClearOutcome | undefined {
  if (typeof value !== "object" || value === null || !("kind" in value)) {
    return undefined;
  }
  if (value.kind === "failed") {
    return parseFailed(value);
  }
  return value.kind === "cleared" &&
    "had" in value &&
    typeof value.had === "boolean"
    ? { kind: "cleared", had: value.had }
    : undefined;
}

export function parseReply(value: unknown): EngineReply | undefined {
  if (
    typeof value !== "object" ||
    value === null ||
    !("kind" in value) ||
    !("id" in value)
  ) {
    return undefined;
  }
  const { kind, id } = value;
  if (!isCount(id)) {
    return undefined;
  }
  // Counting has nothing to tell, so its reply has no outcome.
  if (kind === "count-reply") {
    return { kind, id };
  }
  if (kind === "index-progress") {
    return parseProgress(value, id);
  }
  if (!("outcome" in value)) {
    return undefined;
  }
  if (kind === "report-reply") {
    const outcome = parseReportOutcome(value.outcome);
    return outcome === undefined ? undefined : { kind, id, outcome };
  }
  if (kind === "clear-reply") {
    const outcome = parseClearOutcome(value.outcome);
    return outcome === undefined ? undefined : { kind, id, outcome };
  }
  if (kind === "index-reply") {
    const outcome = parseIndexOutcome(value.outcome);
    return outcome === undefined ? undefined : { kind, id, outcome };
  }
  if (kind === "check-reply") {
    const outcome = parseCheckOutcome(value.outcome);
    return outcome === undefined ? undefined : { kind, id, outcome };
  }
  if (kind === "evidence-reply") {
    const outcome = parseEvidenceOutcome(value.outcome);
    return outcome === undefined ? undefined : { kind, id, outcome };
  }
  if (kind === "example-reply") {
    const outcome = parseExampleOutcome(value.outcome);
    return outcome === undefined ? undefined : { kind, id, outcome };
  }
  return parseTeamReply(kind, id, value.outcome);
}
