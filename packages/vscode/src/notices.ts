// The notices Tulis shows. None of them waits for the writer to answer it.
import { Range, Uri, window, workspace } from "vscode";
import { OPEN_FILE } from "./validate-text.js";

/** Shows a message without waiting for the writer to close it. */
export function tell(message: string): void {
  Promise.resolve(window.showInformationMessage(message)).catch(
    () => undefined,
  );
}

/** A message with one button. Never waits and never rejects. */
export function offer(
  message: string,
  button: string,
  run: () => unknown,
): void {
  Promise.resolve(window.showInformationMessage(message, button))
    .then((choice) => (choice === button ? run() : undefined))
    .catch(() => undefined);
}

/** Opens a file with the cursor on `line`, counted from 1. */
export async function openFile(path: string, line?: number): Promise<void> {
  const document = await workspace.openTextDocument(Uri.file(path));
  await window.showTextDocument(
    document,
    line === undefined
      ? {}
      : { selection: new Range(line - 1, 0, line - 1, 0) },
  );
}

/**
 * Tells what went wrong. When the message is about a file whose place is
 * known, the writer can open it from there.
 */
export function tellAboutFile(
  message: string,
  outcome: {
    readonly kind: string;
    readonly path?: string;
    readonly line?: number;
  },
  say: (message: string) => void = tell,
): void {
  const { path, line } = outcome;
  if (path === undefined) {
    say(message);
  } else {
    offer(message, OPEN_FILE, () => openFile(path, line));
  }
}
