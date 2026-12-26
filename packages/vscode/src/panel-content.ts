// What the side panel shows for the page being written: its flags as a list, or
// words in place of one.
import { window, workspace, type TextDocument } from "vscode";
import { flagsTouching } from "./hover.js";
import type { PairPlace } from "./pair-questions.js";
import {
  MAX_PANEL_FLAGS,
  type PanelFlag,
  type ToPanel,
} from "./panel/panel-messages.js";
import {
  HOVER_LABELS,
  NO_PAGE_MESSAGE,
  PAUSED_MESSAGE,
  RUN_VALIDATE_MESSAGE,
  flagPlace,
  moreFlagsNote,
  panelSummary,
  reviewFixesButton,
} from "./validate-text.js";
import type { PageFlag } from "./worker/messages.js";

/** What is known of a page, from the validator and highlights. */
export interface PageResults {
  readonly flags: (page: TextDocument) => readonly PageFlag[] | undefined;
  readonly status: (page: TextDocument) => string | undefined;
  /** The warnings of the page's last check. The same list until it changes. */
  readonly notes: (page: TextDocument) => readonly string[];
}

/** The flags of a page, as they are to be listed. */
export interface Listing {
  readonly kind: "flags";
  readonly page: TextDocument;
  /** All of the page's flags, also those past the most that are listed. */
  readonly flags: readonly PageFlag[];
  readonly summary: string;
  /** Smaller warnings about the page and the team files. */
  readonly notes: readonly string[];
  /** The flag at the cursor, by its place in the list. */
  readonly current: number | undefined;
}

export type Content = Extract<ToPanel, { kind: "message" }> | Listing;

const MAX_NAME_LENGTH = 1_000;

function message(text: string): Content {
  return { kind: "message", text };
}

/** The active editor's page, when it is Markdown or MDX. */
function activePage(): TextDocument | undefined {
  const page = window.activeTextEditor?.document;
  return page?.languageId === "markdown" || page?.languageId === "mdx"
    ? page
    : undefined;
}

/**
 * The folder whose word pairs the panel shows: the one that holds the active
 * page, or else the only one there is.
 */
export function placeFor(source: PageResults): PairPlace | undefined {
  const page = activePage();
  if (page?.uri.scheme === "file") {
    const holding = workspace.getWorkspaceFolder(page.uri);
    if (holding?.uri.scheme === "file") {
      const checked = source.flags(page) !== undefined;
      return {
        folder: holding.uri.fsPath,
        page: checked ? page : undefined,
      };
    }
  }
  const [only, another] = (workspace.workspaceFolders ?? []).filter(
    ({ uri }) => uri.scheme === "file",
  );
  return only === undefined || another !== undefined
    ? undefined
    : { folder: only.uri.fsPath, page: undefined };
}

/** What there is to show for the active editor's page. */
export function contentFor(
  source: PageResults | undefined,
  chosen: PageFlag | undefined,
): Content {
  if (source === undefined) return message(PAUSED_MESSAGE);
  const editor = window.activeTextEditor;
  const page = activePage();
  if (editor === undefined || page === undefined) {
    return message(NO_PAGE_MESSAGE);
  }
  const flags = source.flags(page);
  const status = source.status(page);
  const summary = status === undefined ? "" : panelSummary(status);
  if (flags === undefined) {
    return message(summary === "" ? RUN_VALIDATE_MESSAGE : summary);
  }
  const listed = flags.slice(0, MAX_PANEL_FLAGS);
  const cursor = editor.selection.active;
  const touching = flagsTouching(listed, cursor, cursor);
  // Of flags that overlap, the one the writer chose stays the open one.
  const here = touching.find((flag) => flag === chosen) ?? touching[0];
  const current = here === undefined ? undefined : listed.indexOf(here);
  const notes = source.notes(page);
  return { kind: "flags", page, flags, summary, notes, current };
}

function panelFlag({ level, start, details }: PageFlag): PanelFlag {
  const { name, youWrote, target, usedIn } = details;
  const rows = [
    { label: HOVER_LABELS.youWrote, text: youWrote },
    { label: HOVER_LABELS[target.kind], text: target.text },
  ];
  if (usedIn !== undefined) {
    rows.push({ label: HOVER_LABELS.usedIn, text: usedIn });
  }
  return { name, about: flagPlace(level, start.line), rows };
}

export function listMessage(
  list: number,
  listing: Listing,
  fixes: number,
): ToPanel {
  const { page, flags, summary, notes, current } = listing;
  const name = page.uri.path.split("/").at(-1) ?? "";
  return {
    kind: "flags",
    list,
    page: name.slice(0, MAX_NAME_LENGTH),
    summary,
    notes,
    note:
      flags.length > MAX_PANEL_FLAGS
        ? moreFlagsNote(MAX_PANEL_FLAGS, flags.length)
        : undefined,
    review: fixes === 0 ? undefined : reviewFixesButton(fixes),
    flags: flags.slice(0, MAX_PANEL_FLAGS).map(panelFlag),
    current,
  };
}
