/**
 * The steps of checking one page against prod, shared by every place that
 * checks pages, so they all give the same answer for the same text.
 */

import { createCacheKey } from "../cache/cache-key.js";
import { findCacheLocation } from "../cache/cache-location.js";
import { readHistoryState, type HistoryState } from "../cache/history-state.js";
import { openCache, type OpenCache } from "../cache/open-cache.js";
import type { TulisConfig } from "../config/config-types.js";
import { loadDecisions } from "../config/load-decisions.js";
import { sumDismissals } from "../config/sum-dismissals.js";
import type { VariantGroup } from "../config/variants-types.js";
import type { GitRunner } from "../git/git-runner.js";
import { usableHistoryState } from "../history/history-pass.js";
import {
  buildIndex,
  type BuiltIndex,
  type IndexProgress,
} from "../indexer/build-index.js";
import type { SkippedAnalysis } from "../indexer/doc-analysis.js";
import { createDocSelector } from "../indexer/list-docs.js";
import { syntaxForPath } from "../markdown/parse-markdown.js";
import { findChangedLines } from "./changed-lines.js";
import { checkPage, type PageCheck } from "./check-page.js";
import type { DismissalTotals } from "./confidence-model.js";
import { loadProdCopy } from "./prod-copy.js";
import type { ChangedLines, ProdCopyProblem } from "./scope-model.js";

/** The parts of an opened repo that a check needs. */
export interface PageCheckRepo {
  /** The working tree root. */
  readonly root: string;
  /** Runs git in the working tree root. */
  readonly runner: GitRunner;
  readonly config: TulisConfig;
  readonly groups: readonly VariantGroup[];
}

/** What a check needs besides the page: opened once, used for every page. */
export interface PageCheckSession {
  readonly repo: PageCheckRepo;
  readonly index: BuiltIndex;
  readonly cache: OpenCache;
  /** Past edits; undefined when there are none to use. */
  readonly history: HistoryState | undefined;
  readonly dismissals: DismissalTotals;
  /** True when the clone is too shallow to use past edits or tell docs apart by age. */
  readonly shallow: boolean;
  /** Problems with the writers' dismissal files, already worded for a writer. */
  readonly decisionWarnings: readonly string[];
}

/** Reads the team's dismissals and past edits, and learns the house style from prod. */
export async function openPageCheckSession(
  repo: PageCheckRepo,
  options: {
    readonly onProgress?: (progress: IndexProgress) => void;
  } = {},
): Promise<PageCheckSession> {
  const decisions = await loadDecisions(repo.root);
  const index = await buildIndex({
    runner: repo.runner,
    config: repo.config,
    groups: repo.groups,
    ...(options.onProgress === undefined
      ? {}
      : { onProgress: options.onProgress }),
  });
  const cache = await openCache(
    await findCacheLocation(repo.runner),
    createCacheKey(repo.groups),
  );
  // Only reads what `tulis index` stored. A shallow clone never uses it.
  const shallow =
    index.recency.kind === "equal" && index.recency.reason === "shallow-clone";
  const history = shallow
    ? undefined
    : usableHistoryState(await readHistoryState(cache), repo.config);
  return {
    repo,
    index,
    cache,
    history,
    dismissals: sumDismissals(decisions.writers),
    shallow,
    decisionWarnings: decisions.warnings,
  };
}

export interface PageToCheck {
  /** Repo-relative with forward slashes. */
  readonly path: string;
  /** The page's text, or its size in bytes when it is over the size limit and was not read. */
  readonly content:
    | { readonly kind: "text"; readonly text: string }
    | { readonly kind: "too-large"; readonly size: number };
}

/** Why a page was not checked. None of these is an error. */
export type PageNotCheckedReason =
  /** Not a .md or .mdx file. */
  | { readonly kind: "not-markdown" }
  /** A Markdown file that the include and exclude settings leave out. */
  | { readonly kind: "not-in-docs-set" }
  /** Larger than maxFileSize. */
  | {
      readonly kind: "too-large";
      readonly size: number;
      readonly limit: number;
    }
  /** Analysing the page skipped it (not English, MDX error, nested too deeply...). */
  | { readonly kind: "skipped"; readonly analysis: SkippedAnalysis };

export type SessionPageCheck =
  | { readonly kind: "not-checked"; readonly reason: PageNotCheckedReason }
  | {
      readonly kind: "checked";
      readonly page: Extract<PageCheck, { kind: "checked" }>;
      /** Undefined when the whole page was asked for. */
      readonly changedLines: ChangedLines | undefined;
      /** Set when the page's prod copy is counted but could not be read again. */
      readonly prodCopyProblem: ProdCopyProblem | undefined;
    };

/**
 * Checks the text given for a page against prod; the file on disk is never
 * read. The path must be repo-relative and already proven to be inside the
 * repo.
 */
export async function checkSessionPage(
  session: PageCheckSession,
  page: PageToCheck,
  options: {
    /** "changed" reports only the lines changed since the merge base. */
    readonly scope: "changed" | "file";
    /** A full commit ID to compare with in place of the prod commit. */
    readonly baseCommit?: string;
  },
): Promise<SessionPageCheck> {
  const { repo, index, cache, history } = session;
  const { path, content } = page;
  const { maxFileSize } = repo.config;
  const notChecked = (reason: PageNotCheckedReason): SessionPageCheck => ({
    kind: "not-checked",
    reason,
  });
  const tooLarge = (size: number): SessionPageCheck =>
    notChecked({ kind: "too-large", size, limit: maxFileSize });

  const syntax = syntaxForPath(path);
  if (syntax === undefined) {
    return notChecked({ kind: "not-markdown" });
  }
  if (createDocSelector(repo.config)(path) === undefined) {
    return notChecked({ kind: "not-in-docs-set" });
  }
  if (content.kind === "too-large") {
    return tooLarge(content.size);
  }
  const { text } = content;
  // Before any git call: a text given by a caller may not have come through
  // the capped file reader.
  const textSize = Buffer.byteLength(text, "utf8");
  if (textSize > maxFileSize) {
    return tooLarge(textSize);
  }

  const prodCopy = await loadProdCopy({
    index,
    cache,
    runner: repo.runner,
    config: repo.config,
    groups: repo.groups,
    path,
  });

  const changedLines =
    options.scope === "changed"
      ? await findChangedLines({
          runner: repo.runner,
          prodCommit: index.prod.commit,
          ...(options.baseCommit === undefined
            ? {}
            : { base: options.baseCommit }),
          path,
          text,
          maxFileSize,
        })
      : undefined;

  const checked = checkPage({
    index,
    config: repo.config,
    groups: repo.groups,
    path,
    text,
    syntax,
    ...(prodCopy.kind === "found" ? { prodCopy: prodCopy.copy } : {}),
    ...(changedLines === undefined ? {} : { changedLines }),
    ...(history === undefined ? {} : { groupSwaps: history.swaps.groups }),
    dismissals: session.dismissals,
  });
  if (checked.kind === "too-large") {
    return tooLarge(checked.size);
  }
  if (checked.kind === "skipped") {
    return notChecked({ kind: "skipped", analysis: checked.analysis });
  }
  return {
    kind: "checked",
    page: checked,
    changedLines,
    prodCopyProblem:
      prodCopy.kind === "unavailable" ? prodCopy.problem : undefined,
  };
}
