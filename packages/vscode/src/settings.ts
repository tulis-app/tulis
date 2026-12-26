// The two settings Tulis has. A repo's own .vscode/settings.json can hold
// anything, so only the value true switches one on.
import { workspace, type Disposable, type Uri } from "vscode";

const SECTION = "tulis";
const WHOLE_PAGE = "checkWholePage";
const PROBLEMS = "showInProblems";

/** True when the whole page is to be flagged, for this page's folder. */
export function checksWholePage(page: Uri): boolean {
  const value: unknown = workspace
    .getConfiguration(SECTION, page)
    .get(WHOLE_PAGE);
  return value === true;
}

/** True when flags are also to be listed in the Problems panel. */
export function showsInProblems(): boolean {
  const value: unknown = workspace.getConfiguration(SECTION).get(PROBLEMS);
  return value === true;
}

/** Says which of the two may have changed. */
export function onSettingsChange(listeners: {
  readonly wholePage: () => void;
  readonly problems: () => void;
}): Disposable {
  return workspace.onDidChangeConfiguration((change) => {
    if (change.affectsConfiguration(`${SECTION}.${WHOLE_PAGE}`)) {
      listeners.wholePage();
    }
    if (change.affectsConfiguration(`${SECTION}.${PROBLEMS}`)) {
      listeners.problems();
    }
  });
}
