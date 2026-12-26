// Checks the text of one page for the editor. Runs in the worker.
import { stat } from "node:fs/promises";
import { join } from "node:path";
import {
  checkSessionPage,
  checkStatsEvent,
  createPageLocator,
  ignoreCommentMessage,
  locatePageFile,
  moreWarningsMessage,
  openPageCheckSession,
  prodCopyUnavailableMessage,
  shownLevel,
  toSafeText,
  wholePageFallbackMessage,
  type PageCheck,
  type PageNotCheckedReason,
  type SessionPageCheck,
  type VariantGroup,
} from "@tulis/pena";
import { recordCount } from "./fix-counter.js";
import { createFlagDescriber, toPlace } from "./flag-details.js";
import type { FolderTurns } from "./folder-turns.js";
import {
  MAX_NOTES,
  MAX_SHOWN_LENGTH,
  type CheckOutcome,
  type CheckRequest,
  type NotCheckedReason,
  type PageFlag,
  type WorkerSetup,
} from "./messages.js";
import { failed, failureIn, openFolder } from "./open-folder.js";

type PageToRead = Pick<
  CheckRequest,
  "folder" | "file" | "text" | "count" | "whole"
>;
type CheckedPage = Extract<PageCheck, { kind: "checked" }>;

export interface PageChecker {
  /** Never rejects. */
  check(request: PageToRead): Promise<CheckOutcome>;
}

interface Answer {
  readonly outcome: CheckOutcome;
  /** Adds the page to the local stats; only for a page that was checked. */
  readonly count?: () => Promise<void>;
}

function notChecked(reason: NotCheckedReason): Answer {
  return { outcome: { kind: "not-checked", reason } };
}

/** The path of the repo's config file, or undefined when it has none. */
async function settingsFile(root: string): Promise<string | undefined> {
  const path = join(root, ".tulis", "config.yaml");
  try {
    return (await stat(path)).isFile() ? path : undefined;
  } catch {
    return undefined;
  }
}

/** Holds no text from the page: an MDX error message can quote it. */
function toReason(
  reason: Exclude<PageNotCheckedReason, { kind: "not-in-docs-set" }>,
): NotCheckedReason {
  if (reason.kind !== "skipped") {
    return reason;
  }
  const { analysis } = reason;
  switch (analysis.reason) {
    case "invalid-mdx":
      return { kind: "invalid-mdx", line: analysis.line };
    case "preparation-error":
      return { kind: "unreadable" };
    case "non-english":
    case "too-deep":
    case "time-limit":
      return { kind: analysis.reason };
  }
}

/** The shown flags and rewrites of a page, in page order. */
export function pageFlags(
  text: string,
  page: CheckedPage,
  groups?: readonly VariantGroup[],
): PageFlag[] {
  const found = [
    ...page.outcome.flags.map((flag) => ({
      subject: flag,
      level: shownLevel(flag.confidence),
      range: flag.observation.range,
    })),
    ...page.rewrites.map((rewrite) => ({
      subject: rewrite,
      level: shownLevel(rewrite.confidence),
      range: rewrite.range,
    })),
  ];
  const locate = createPageLocator(text);
  const { docType } = page;
  const describe = createFlagDescriber({
    text,
    docType: docType.from === "none" ? undefined : docType.type,
    locate,
    ...(groups === undefined ? {} : { groups }),
  });
  return (
    found
      // An empty range can't be shown.
      .filter(({ range }) => range.end > range.start)
      // The sort is stable, so a flag stays before a rewrite at the same start.
      .sort((a, b) => a.range.start - b.range.start)
      .map(({ subject, level, range }) => {
        const { start, end } = locate(range);
        return {
          level,
          start: toPlace(start),
          end: toPlace(end),
          ...describe(subject),
        };
      })
  );
}

// The cut text gets "..." after it.
const NOTE_OPTIONS = { maxLength: MAX_SHOWN_LENGTH - 3 };
// Line breaks that toSafeText leaves alone.
const SEPARATORS = /[\u2028\u2029]/g;

/**
 * At most MAX_NOTES lines, each safe to show. When some are left out, or
 * `more` were never worded, the last line says how many there are.
 */
export function shownNotes(notes: readonly string[], more = 0): string[] {
  const cut = more > 0 || notes.length > MAX_NOTES;
  const kept = cut ? notes.slice(0, MAX_NOTES - 1) : notes;
  const lines = kept.map((note) =>
    toSafeText(note, NOTE_OPTIONS).replace(SEPARATORS, "?"),
  );
  if (cut) {
    lines.push(moreWarningsMessage(notes.length - kept.length + more));
  }
  return lines;
}

/** The warnings about the page itself, in the order the command line shows them. */
function pageNotes(
  result: Extract<SessionPageCheck, { kind: "checked" }>,
  prodBranch: string,
  path: string,
): string[] {
  const { page, changedLines, prodCopyProblem } = result;
  const notes: string[] = [];
  if (changedLines?.kind === "whole-file") {
    notes.push(
      wholePageFallbackMessage(changedLines.reason, prodBranch, path, false),
    );
  }
  if (prodCopyProblem !== undefined) {
    notes.push(prodCopyUnavailableMessage(prodCopyProblem, prodBranch, path));
  }
  notes.push(...page.ignoreWarnings.map(ignoreCommentMessage));
  return notes;
}

/** Never rejects. */
async function checkOnce(
  setup: WorkerSetup,
  { folder, file, text, count, whole }: PageToRead,
): Promise<Answer> {
  try {
    const opened = await openFolder(setup, folder);
    if (opened === undefined) {
      return { outcome: failed("not-a-repo") };
    }
    const { repo, seeds } = opened;
    const place = await locatePageFile({
      repoRoot: repo.root,
      absolutePath: file,
    });
    if (place.kind !== "found") {
      const kind = place.kind === "not-a-file" ? "missing" : place.kind;
      return notChecked({ kind });
    }
    const session = await openPageCheckSession(repo);
    const result = await checkSessionPage(
      session,
      { path: place.path, content: { kind: "text", text } },
      { scope: whole ? "file" : "changed" },
    );
    if (result.kind === "not-checked") {
      const { reason } = result;
      return notChecked(
        reason.kind === "not-in-docs-set"
          ? { kind: reason.kind, settings: await settingsFile(repo.root) }
          : toReason(reason),
      );
    }
    const { page, changedLines } = result;
    const outcome: CheckOutcome = {
      kind: "checked",
      lines: changedLines?.kind === "changed" ? "changed" : "all",
      flags: pageFlags(text, page, repo.groups),
      notes: shownNotes(
        [
          ...pageNotes(result, session.index.prod.branch, place.path),
          ...opened.notes,
          ...session.decisionWarnings,
        ],
        page.moreIgnoreWarnings,
      ),
    };
    return count
      ? {
          outcome,
          count: () => recordCount(repo.runner, seeds, checkStatsEvent([page])),
        }
      : { outcome };
  } catch (error) {
    return { outcome: await failureIn(setup, folder, error) };
  }
}

export function createPageChecker(
  setup: WorkerSetup,
  turns: FolderTurns,
): PageChecker {
  return {
    async check(request) {
      const { outcome } = await turns.run(
        request.folder,
        () => checkOnce(setup, request),
        // Counting is part of the folder's turn, so two counts are never
        // written at once, but the answer does not wait for it.
        (answer) => answer.count?.(),
      );
      return outcome;
    },
  };
}
