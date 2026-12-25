// Checks the text of one page for the editor. Runs in the worker.
import {
  checkSessionPage,
  checkStatsEvent,
  createPageLocator,
  findCacheLocation,
  localDay,
  locatePageFile,
  openPageCheckSession,
  recordStats,
  shownLevel,
  type PageCheck,
  type PageNotCheckedReason,
  type VariantGroup,
  type GitRunner,
} from "@tulis/pena";
import { createFlagDescriber, toPlace } from "./flag-details.js";
import type { FolderIndexer } from "./folder-indexer.js";
import type {
  CheckOutcome,
  CheckRequest,
  NotCheckedReason,
  PageFlag,
  WorkerSetup,
} from "./messages.js";
import { failed, failureFor, openFolder } from "./open-folder.js";

type PageToRead = Pick<CheckRequest, "folder" | "file" | "text" | "count">;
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

/** Holds no text from the page: an MDX error message can quote it. */
function toReason(reason: PageNotCheckedReason): NotCheckedReason {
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
export function pageFlags(text: string, page: CheckedPage): PageFlag[] {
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

/** Never rejects: a problem with the stats must change nothing else. */
async function countCheck(
  runner: GitRunner,
  seeds: readonly VariantGroup[],
  page: CheckedPage,
): Promise<void> {
  try {
    await recordStats({
      location: await findCacheLocation(runner),
      seeds,
      day: localDay(new Date()),
      event: checkStatsEvent([page]),
    });
  } catch {
    // Stats are a side note.
  }
}

/** Never rejects. */
async function checkOnce(
  setup: WorkerSetup,
  { folder, file, text, count }: PageToRead,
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
      { scope: "changed" },
    );
    if (result.kind === "not-checked") {
      return notChecked(toReason(result.reason));
    }
    const { page, changedLines } = result;
    const outcome: CheckOutcome = {
      kind: "checked",
      lines: changedLines?.kind === "changed" ? "changed" : "all",
      flags: pageFlags(text, page),
    };
    return count
      ? { outcome, count: () => countCheck(repo.runner, seeds, page) }
      : { outcome };
  } catch (error) {
    return { outcome: failureFor(error) };
  }
}

export function createPageChecker(
  setup: WorkerSetup,
  learning: Pick<FolderIndexer, "settled">,
): PageChecker {
  // For each folder, what its next check has to wait for.
  const turns = new Map<string, Promise<unknown>>();
  return {
    check(request) {
      const { folder } = request;
      const answer = (turns.get(folder) ?? Promise.resolve()).then(async () => {
        // Learning the folder and checking it at once would build its index twice.
        await learning.settled(folder);
        return checkOnce(setup, request);
      });
      const outcome = answer.then((found) => found.outcome);
      // Counting is part of the folder's turn, so two counts are never written
      // at once, but the answer does not wait for it.
      turns.set(
        folder,
        answer.then((found) => found.count?.()),
      );
      return outcome;
    },
  };
}
