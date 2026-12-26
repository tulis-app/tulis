// Puts every fix of a page into VS Code's own change preview, all unticked, for
// the writer to pick from.
import {
  Range,
  workspace,
  type TextDocument,
  type WorkspaceEditEntryMetadata,
} from "vscode";
import { showPage } from "./flag-panel.js";
import { appliedGroups, groupPageFixes, type FixGroup } from "./page-fixes.js";
import { changeFor, recheckFixedPage } from "./quick-fix.js";
import { NO_FIXES_MESSAGE } from "./validate-text.js";
import type { CountEvent } from "./worker/count-messages.js";
import type { PageFlag, PagePlace } from "./worker/messages.js";

export interface FixReviewOptions {
  /** Undefined when the page has no result. */
  readonly flags: (page: TextDocument) => readonly PageFlag[] | undefined;
  /** For the writer's local stats. */
  readonly count: (page: TextDocument, event: CountEvent) => void;
  readonly tell: (message: string) => void;
}

export interface FixReview {
  /** How many ticks the preview of these flags would show. */
  readonly fixCount: (page: TextDocument, flags: readonly PageFlag[]) => number;
  /**
   * Opens the preview. Resolves once it is answered and all that follows is
   * done, which may be never, so nothing may wait for this.
   */
  readonly review: (page: TextDocument) => Promise<void>;
  /** Answers that come after this are ignored. */
  readonly dispose: () => void;
}

// Without the tick box VS Code would put every fix in at once.
const UNTICKED: WorkspaceEditEntryMetadata = {
  needsConfirmation: true,
  label: "Tulis",
};

function groupsOf(
  page: TextDocument,
  flags: readonly PageFlag[],
): readonly FixGroup[] {
  return groupPageFixes(flags, (start: PagePlace, end: PagePlace) =>
    page.getText(
      new Range(start.line, start.character, end.line, end.character),
    ),
  );
}

export function createFixReview(options: FixReviewOptions): FixReview {
  // The panel asks often, and a page can have thousands of flags. Flags that
  // move or lose a fix come as a new list.
  const counts = new WeakMap<readonly PageFlag[], number>();
  let disposed = false;
  // A function, because it can change while an answer is awaited.
  const isDisposed = (): boolean => disposed;

  /** Checks the page again, and then counts what went in. */
  async function applied(
    page: TextDocument,
    before: string,
    groups: readonly FixGroup[],
  ): Promise<void> {
    const address = page.uri.toString();
    const now =
      workspace.textDocuments.find(
        (document) => document.uri.toString() === address,
      ) ?? page;
    const after = now.getText();
    const found = appliedGroups({ before, after, groups });
    await recheckFixedPage(page);
    if (found !== undefined && found.length > 0) {
      const checks = found.flatMap((group) => group.checks);
      options.count(page, { kind: "saved", checks });
    }
  }

  return {
    fixCount(page, flags) {
      let count = counts.get(flags);
      if (count === undefined) {
        count = groupsOf(page, flags).length;
        counts.set(flags, count);
      }
      return count;
    },
    async review(page) {
      const flags = options.flags(page);
      if (disposed || flags === undefined) return;
      const groups = groupsOf(page, flags);
      if (groups.length === 0) {
        options.tell(NO_FIXES_MESSAGE);
        return;
      }
      const before = page.getText();
      const edits = groups.map((group) => group.edit);
      let accepted: boolean;
      try {
        accepted = await workspace.applyEdit(changeFor(page, edits, UNTICKED));
      } catch {
        return;
      }
      // The answer can come long after Tulis was closed.
      if (isDisposed()) return;
      if (!accepted) {
        // Where the keyboard goes then is left to VS Code.
        options.count(page, { kind: "preview" });
        return;
      }
      // So that the next undo key goes to the page. Not waited for.
      if (!page.isClosed) {
        Promise.resolve(showPage(page)).catch(() => undefined);
      }
      await applied(page, before, groups);
    },
    dispose() {
      disposed = true;
    },
  };
}
