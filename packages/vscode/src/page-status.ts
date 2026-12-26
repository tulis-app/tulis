// The status bar item that says how the page being written is doing.
import {
  StatusBarAlignment,
  window,
  type StatusBarItem,
  type TextDocument,
} from "vscode";
import { STATUS_TOOLTIP } from "./validate-text.js";

export interface PageStatus {
  /** Call when what there is to say about a page may have changed. */
  readonly refresh: () => void;
  readonly dispose: () => void;
}

function createItem(): StatusBarItem {
  const item = window.createStatusBarItem(StatusBarAlignment.Left);
  item.name = "Tulis";
  item.tooltip = STATUS_TOOLTIP;
  item.command = "tulis.showFlags";
  return item;
}

/**
 * Shows the text for the active editor's page, and hides the item when there
 * is none. A screen reader is given `labelFor`, which holds nothing that
 * changes many times a second.
 */
export function createPageStatus(
  textFor: (page: TextDocument) => string | undefined,
  labelFor: (page: TextDocument) => string | undefined = textFor,
): PageStatus {
  // Made when there is first something to say.
  let item: StatusBarItem | undefined;

  function refresh(): void {
    const page = window.activeTextEditor?.document;
    const text = page === undefined ? undefined : textFor(page);
    if (page === undefined || text === undefined) {
      item?.hide();
      return;
    }
    item ??= createItem();
    item.text = text;
    const label = labelFor(page) ?? text;
    // Setting the same label again could have it read out again.
    if (item.accessibilityInformation?.label !== label) {
      item.accessibilityInformation = { label };
    }
    item.show();
  }

  const listener = window.onDidChangeActiveTextEditor(refresh);

  return {
    refresh,
    dispose: () => {
      listener.dispose();
      item?.dispose();
    },
  };
}
