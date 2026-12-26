// Turns one flag or sentence rewrite into what the editor shows for it and the
// edits that fix it. Runs in the worker.
import {
  ALL_DOC_TYPES_NOTE,
  TEMPLATE_REWRITE_CHECK,
  TEAM_CHOICE_NOTE,
  countValues,
  describeFlag,
  evidenceSubjectFor,
  planFlagFix,
  toSafeText,
  type CheckFlag,
  type FixEdit,
  type FlagText,
  type PageRange,
  type PagePosition,
  type TemplateRewrite,
  groupForDimension,
  type VariantGroup,
} from "@tulis/pena";
import {
  MAX_COUNTS,
  MAX_EDITS,
  MAX_EDIT_LENGTH,
  parseEvidence,
  type FlagDetails,
  type FlagEvidence,
  type FlagFix,
  type PageEdit,
  type PagePlace,
} from "./messages.js";
import { isCheck, isId } from "./team-messages.js";

/** A title is one row of a menu, so what it quotes is cut short. */
const TITLE_VALUE = { maxLength: 60 };

type Subject = CheckFlag | TemplateRewrite;

/** The page the flags are on. */
export interface FlaggedPage {
  /** The text as the editor has it. */
  readonly text: string;
  /** Undefined when the page has no doc type. */
  readonly docType: string | undefined;
  /** Where a range of the parsed source is in `text`. */
  readonly locate: (range: FixEdit["range"]) => PageRange;
  /** The word groups the page was checked with. */
  readonly groups?: readonly VariantGroup[];
}

export interface Described {
  readonly details: FlagDetails;
  readonly fix: FlagFix;
  readonly evidence: FlagEvidence | undefined;
  readonly dismiss: string | undefined;
  readonly term: string | undefined;
}

const BOM = String.fromCodePoint(0xfeff);
const NONE: FlagFix = { kind: "none" };

/** Pena counts lines and columns from 1; the editor counts both from 0. */
export function toPlace({ line, column }: PagePosition): PagePlace {
  return { line: line - 1, character: column - 1 };
}

function toDetails({
  name,
  youWrote,
  target,
  teamChoice,
  usedIn,
}: FlagText): FlagDetails {
  return {
    name,
    youWrote,
    target: teamChoice
      ? { kind: target.kind, text: `${target.text}, ${TEAM_CHOICE_NOTE}` }
      : target,
    usedIn:
      usedIn?.allDocTypes === true
        ? `${usedIn.docs} ${ALL_DOC_TYPES_NOTE}`
        : usedIn?.docs,
  };
}

/** What the lightbulb shows; `houseStyle` is already safe to show. */
function titleOf(subject: Subject, houseStyle: string): string {
  if (!("observation" in subject)) {
    return "Tulis: use the common sentence";
  }
  const { suggestion } = subject;
  return suggestion === undefined
    ? `Tulis: change to house style (${toSafeText(houseStyle, TITLE_VALUE)})`
    : `Tulis: change to "${toSafeText(suggestion, TITLE_VALUE)}"`;
}

/**
 * The edits in the editor's places, with the exact text of the page; undefined
 * when there are too many, one is too long, or none of them changes anything.
 */
function toEdits(
  planned: readonly FixEdit[],
  source: string,
  locate: FlaggedPage["locate"],
): readonly PageEdit[] | undefined {
  if (planned.length > MAX_EDITS) {
    return undefined;
  }
  const edits: PageEdit[] = [];
  for (const { range, text } of planned) {
    const before = source.slice(range.start, range.end);
    if (before.length > MAX_EDIT_LENGTH || text.length > MAX_EDIT_LENGTH) {
      return undefined;
    }
    if (before === text) {
      continue;
    }
    const { start, end } = locate(range);
    edits.push({
      start: toPlace(start),
      end: toPlace(end),
      before,
      after: text,
    });
  }
  return edits.length === 0 ? undefined : edits;
}

/**
 * What the flag's evidence starts from; undefined when it breaks a limit, so
 * that one odd flag never makes the whole answer be refused.
 */
function toEvidence(subject: Subject): FlagEvidence | undefined {
  return parseEvidence({
    subject: evidenceSubjectFor(subject),
    // A sentence pattern has no other way of writing it to count against.
    counts: "observation" in subject ? countValues(subject, MAX_COUNTS) : [],
  });
}

/** When this fix is picked, if not every fix on the page can go in. */
function fixOrder(subject: Subject): 1 | 2 | 3 {
  if (!("observation" in subject)) return 1;
  return subject.suggestion === undefined ? 3 : 2;
}

/** The check a fix of this flag is counted for. */
function fixedCheck(subject: Subject): string | undefined {
  if (!("observation" in subject)) {
    return TEMPLATE_REWRITE_CHECK;
  }
  const { dimension } = subject.observation;
  return isCheck(dimension) ? dimension : undefined;
}

/**
 * The check a dismissal of this flag counts for; undefined when the messages
 * don't accept its ID, so that one odd flag never makes the whole answer be
 * refused.
 */
function dismissedCheck(subject: Subject): string | undefined {
  if (!("observation" in subject)) {
    return TEMPLATE_REWRITE_CHECK;
  }
  const { dimension, teamChoice } = subject.verdict;
  return teamChoice === undefined && isCheck(dimension) ? dimension : undefined;
}

/** The group a term can be chosen for: only one of words that mean the same. */
function termGroup(
  subject: Subject,
  groups: readonly VariantGroup[],
): string | undefined {
  if (!("observation" in subject)) return undefined;
  const group = groupForDimension(subject.observation.dimension, groups);
  return group?.kind === "synonym" && isId(group.id) ? group.id : undefined;
}

export function createFlagDescriber({
  text,
  docType,
  locate,
  groups = [],
}: FlaggedPage): (subject: Subject) => Described {
  // Ranges are offsets into the text without its byte order mark.
  const source = text.startsWith(BOM) ? text.slice(BOM.length) : text;
  return (subject) => {
    const words = describeFlag(subject, docType);
    const planned = planFlagFix(subject, text);
    const edits =
      planned === undefined ? undefined : toEdits(planned, source, locate);
    return {
      details: toDetails(words),
      fix:
        edits === undefined
          ? NONE
          : {
              kind: "edits",
              title: titleOf(subject, words.target.text),
              edits,
              order: fixOrder(subject),
              check: fixedCheck(subject),
            },
      evidence: toEvidence(subject),
      dismiss: dismissedCheck(subject),
      term: termGroup(subject, groups),
    };
  };
}
