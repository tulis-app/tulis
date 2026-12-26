// What Tulis says after learning a folder, besides what it learned. Each is
// said once while the window is open, however often a folder is learned.
import { commands } from "vscode";
import { offer, tell } from "./notices.js";
import {
  OPEN_REPORT,
  SHALLOW_MESSAGE,
  tooFewDocsMessage,
} from "./validate-text.js";

/** The command that opens the house style report. */
export const OPEN_REPORT_COMMAND = "tulis.openReport";

export type FolderNotices = (
  folder: string,
  learned: {
    readonly tooFewDocs:
      { readonly found: number; readonly needed: number } | undefined;
    readonly shallow: boolean;
  },
) => void;

export function createFolderNotices(): FolderNotices {
  const tooFew = new Set<string>();
  let saidShallow = false;
  return (folder, { tooFewDocs, shallow }) => {
    if (tooFewDocs !== undefined && !tooFew.has(folder)) {
      tooFew.add(folder);
      offer(tooFewDocsMessage(tooFewDocs), OPEN_REPORT, () =>
        commands.executeCommand(OPEN_REPORT_COMMAND),
      );
    }
    if (shallow && !saidShallow) {
      saidShallow = true;
      tell(SHALLOW_MESSAGE);
    }
  };
}
