// What the side panel shows for the page being written: its flags as a list, or
// words in place of one.
import { window, type TextDocument } from "vscode";
import { flagsTouching } from "./hover.js";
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
} from "./validate-text.js";
import type { PageFlag } from "./worker/messages.js";

/** What is known of a page, from the validator and highlights. */
export interface PageResults {
  readonly flags: (page: TextDocument) => readonly PageFlag[] | undefined;
  readonly status: (page: TextDocument) => string | undefined;
}

/** The flags of a page, as they are to be listed. */
export interface Listing {
  readonly kind: "flags";
  readonly page: TextDocument;
  /** All of the page's flags, also those past the most that are listed. */
  readonly flags: readonly PageFlag[];
  readonly summary: string;
  /** The flag at the cursor, by its place in the list. */
  readonly current: number | undefined;
}

export type Content = Extract<ToPanel, { kind: "message" }> | Listing;

const MAX_NAME_LENGTH = 1_000;

function message(text: string): Content {
  return { kind: "message", text };
}

/** What there is to show for the active editor's page. */
export function contentFor(
  source: PageResults | undefined,
  chosen: PageFlag | undefined,
): Content {
  if (source === undefined) return message(PAUSED_MESSAGE);
  const editor = window.activeTextEditor;
  const language = editor?.document.languageId;
  if (editor === undefined || (language !== "markdown" && language !== "mdx")) {
    return message(NO_PAGE_MESSAGE);
  }
  const page = editor.document;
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
  return { kind: "flags", page, flags, summary, current };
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

export function listMessage(list: number, listing: Listing): ToPanel {
  const { page, flags, summary, current } = listing;
  const name = page.uri.path.split("/").at(-1) ?? "";
  return {
    kind: "flags",
    list,
    page: name.slice(0, MAX_NAME_LENGTH),
    summary,
    note:
      flags.length > MAX_PANEL_FLAGS
        ? moreFlagsNote(MAX_PANEL_FLAGS, flags.length)
        : undefined,
    flags: flags.slice(0, MAX_PANEL_FLAGS).map(panelFlag),
    current,
  };
}
